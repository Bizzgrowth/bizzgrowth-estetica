import { CANAL_CHATWOOT_RED, redDeCanalChatwoot, type RedSocial } from '../../comun/contratos';
import { leerBandejasIa, VARIABLE_BANDEJAS_IA } from '../chatwoot-botones/bandejas-ia';

/**
 * (M3 «Instagram y Facebook»): qué bandeja de Chatwoot es la de los mensajes directos de Instagram o
 * de Facebook (Messenger). Una sola regla, pura, para todo el CRM: el sincronizador, el alta desde Chatwoot y la pantalla
 * «Instagram y Facebook».
 *
 * **La fuente es Chatwoot** (`GET /inboxes`, que el sincronizador ya lee): una bandeja `Channel::Instagram` o
 * `Channel::FacebookPage` (v4.17.1, `Conversations::MessageWindowService`, leído en el contenedor). Ni el
 * `.env` ni una lista escrita a mano: la bandeja que se conecte el día que lleguen los accesos se reconoce sola.
 *
 * Que sus conversaciones ENTREN al CRM (lead con origen `instagram` o `facebook`, ficha y pipeline) lo decide el tope
 * técnico `CRM_REDES_DM` (solo `encendido` lo enciende; por defecto, apagado). Que la IA responda en ellas es otra cosa:
 * el asistente conectado a la bandeja (pantalla «Instagram y Facebook») y la bandeja en `CRM_BANDEJAS_IA` y
 * `AGENTE_BANDEJAS`.
 */

export const VARIABLE_REDES_DM = 'CRM_REDES_DM';

/** ¿Entran al CRM los mensajes directos de Instagram y Facebook? Solo `encendido`. */
export function redesDmEncendido(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return (entorno[VARIABLE_REDES_DM] ?? '').trim().toLowerCase() === 'encendido';
}

/** La red de una bandeja de Chatwoot (`channel_type`), o `null`. Pura. */
export function redDeBandeja(b: { channel_type?: string | null }): RedSocial | null {
  return redDeCanalChatwoot(b.channel_type);
}

/**
 * la marca con la que Chatwoot v4.17.1 señala un mensaje directo de Instagram que llegó por la
 * bandeja de una PÁGINA DE FACEBOOK con una cuenta de Instagram vinculada (`additional_attributes.type` de la
 * conversación: `app/builders/messages/instagram/messenger/message_builder.rb:30-31`). Pasa cuando no hay una bandeja
 * `Channel::Instagram` propia para esa cuenta: `Webhooks::InstagramEventsJob#find_channel` busca primero
 * `Channel::Instagram` y, si no hay, la `Channel::FacebookPage` con ese `instagram_id`
 * (`app/jobs/webhooks/instagram_events_job.rb:117-125`). Chatwoot le pone el icono de Messenger (el de la bandeja), pero
 * la persona escribió por Instagram.
 */
export const TIPO_DM_INSTAGRAM = 'instagram_direct_message';

/** ¿Es un mensaje directo de Instagram (por los `additional_attributes` de la conversación)? Pura. */
export function esDmInstagram(atributos: unknown): boolean {
  return !!atributos && typeof atributos === 'object' && (atributos as Record<string, unknown>)['type'] === TIPO_DM_INSTAGRAM;
}

/**
 * la red por la que escribió la persona. La de la bandeja, salvo un mensaje directo de Instagram que entró por la
 * bandeja de una página de Facebook ({@link TIPO_DM_INSTAGRAM}): ese es de Instagram. Pura.
 */
export function redDeConversacion(redBandeja: RedSocial, c: { dmInstagram?: boolean }): RedSocial {
  return redBandeja === 'facebook' && c.dmInstagram === true ? 'instagram' : redBandeja;
}

/**
 * las bandejas de Instagram o Facebook donde el equipo técnico dejó lista la IA: `CRM_REDES_DM=encendido` y la
 * bandeja en `CRM_BANDEJAS_IA`. Sin la variable, o mal escrita, ninguna: se cierra, no se abre. Que la IA esté
 * de verdad encendida es además que el asistente esté conectado a la bandeja en Chatwoot (lo decide el negocio). Pura.
 */
export function bandejasRedesConIa(entorno: NodeJS.ProcessEnv = process.env): ReadonlySet<number> {
  if (!redesDmEncendido(entorno)) return new Set();
  try {
    return new Set((leerBandejasIa(entorno[VARIABLE_BANDEJAS_IA]) ?? []).map(Number));
  } catch {
    return new Set();
  }
}

/**
 * El id del canal de la persona en esa bandeja (`source_id` de su `contact_inbox`: el id de Instagram o de Messenger con
 * el que Meta la identifica ante la página), si `contacto` (el `payload` de `contacts#show`) es ese contacto y tiene un
 * `contact_inbox` de esa bandeja con el canal de esa red. `null` si no. Pura.
 *
 * Es la verificación del alta para quien no trae celular: el contacto existe en la bandeja de la red y Meta le dio un id.
 */
export function idDelCanal(contacto: Record<string, unknown> | null, contactoId: number, bandejaId: number, red: RedSocial): string | null {
  if (!contacto || Number(contacto['id']) !== contactoId) return null;
  const lista = Array.isArray(contacto['contact_inboxes']) ? (contacto['contact_inboxes'] as unknown[]) : [];
  for (const crudo of lista) {
    const ci = crudo && typeof crudo === 'object' ? (crudo as Record<string, unknown>) : {};
    const bandeja = ci['inbox'] && typeof ci['inbox'] === 'object' ? (ci['inbox'] as Record<string, unknown>) : {};
    if (Number(bandeja['id']) !== bandejaId || bandeja['channel_type'] !== CANAL_CHATWOOT_RED[red]) continue;
    const fuente = typeof ci['source_id'] === 'string' ? ci['source_id'].trim() : '';
    if (/^[0-9]{1,40}$/.test(fuente)) return fuente;
  }
  return null;
}

/** La identidad de quien comentó o escribió, por su id en la red (`instagram:<id>`, `facebook:<id>`). */
export function identidadDeRed(red: RedSocial, id: string): string {
  return `${red}:${id}`;
}

/** Nombres que Chatwoot pone cuando Meta no le da el perfil: «John Doe» (Messenger) o vacío (Instagram). */
const NOMBRE_DE_RELLENO = /^(john doe|unknown|desconocido|sin nombre)$/i;

/**
 * el nombre con que se ve a quien escribe por Instagram o Facebook. Chatwoot 4.17.1 guarda el
 * nombre que da Meta y, en Instagram, el usuario aparte (`additional_attributes.social_instagram_user_name` o
 * `social_profiles.instagram`, `instagram/webhooks_base_service.rb:31-44`); si Meta no da el perfil, el contacto queda
 * sin nombre (Instagram) o «John Doe» (Messenger, `messages/facebook/message_builder.rb:136-140`). Devuelve el nombre real
 * o, si no hay, «@usuario»; `renombrar` dice si el contacto de Chatwoot está sin nombre (o con el de relleno) y hay algo
 * mejor que ponerle. Pura.
 */
export function nombreDeContactoRed(contacto: Record<string, unknown> | null): { nombre: string | null; renombrar: boolean } {
  if (!contacto) return { nombre: null, renombrar: false };
  const crudo = typeof contacto['name'] === 'string' ? contacto['name'].replace(/\s+/g, ' ').trim() : '';
  const real = crudo && !NOMBRE_DE_RELLENO.test(crudo) && !/^\+?[0-9 ]+$/.test(crudo) ? crudo : null;
  const extra = contacto['additional_attributes'] && typeof contacto['additional_attributes'] === 'object' ? (contacto['additional_attributes'] as Record<string, unknown>) : {};
  const perfiles = extra['social_profiles'] && typeof extra['social_profiles'] === 'object' ? (extra['social_profiles'] as Record<string, unknown>) : {};
  const usuarioCrudo = [extra['social_instagram_user_name'], perfiles['instagram'], perfiles['facebook']].find((x) => typeof x === 'string' && x.trim());
  const usuario = typeof usuarioCrudo === 'string' ? usuarioCrudo.trim().replace(/^@+/, '').slice(0, 60) : null;
  const nombre = real ?? (usuario && /^[A-Za-z0-9._]{1,60}$/.test(usuario) ? `@${usuario}` : null);
  return { nombre, renombrar: !real && nombre !== null };
}
