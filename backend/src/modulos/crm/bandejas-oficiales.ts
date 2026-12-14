/**
 * qué bandeja de Chatwoot es una **línea oficial adicional**: un número de WhatsApp por la API oficial
 * de Meta (Cloud API) que el negocio conecta sola desde «Números oficiales (API de Meta)»
 * (`chatwoot-botones/numeros-oficiales.ts`), o que un técnico conecta desde Chatwoot. Una sola regla, pura, para todo el
 * CRM: el menú, el sincronizador (`crm/sincronizador-chatwoot.ts`) y lo que de él depende. Gemela de `bandejas-qr.ts`
 * .
 *
 * **La fuente es Chatwoot** (`GET /inboxes`, que el sincronizador ya lee): una bandeja es una línea oficial adicional si
 * es `Channel::Whatsapp` con `provider = whatsapp_cloud` (Chatwoot v4.17.1, `_inbox.json.jbuilder#L128`) y NO es una de
 * las líneas fijas del `.env`:
 *  · las de `CHATWOOT_BANDEJAS_CRM` (producción: `4,6`, las líneas oficiales, que siguen con su tratamiento de siempre), y
 * las de `CRM_BANDEJAS_IA` (producción `5,6`). Una línea con IA la pone el equipo en las tres variables,
 *    como la línea con IA; entonces deja de ser «adicional».
 * Sin `.env` nuevo ni tabla: un número que se conecte mañana entra solo. Con `CHATWOOT_BANDEJAS_CRM` vacía (el CRM lee
 * todas las bandejas, modo antiguo) o con `CRM_BANDEJAS_IA` mal escrita, NINGUNA es adicional (se cierra, no se abre): así
 * las de `CHATWOOT_BANDEJAS_CRM` nunca pueden caer en el menú por una variable vacía o una errata.
 *
 * Lo que eso cambia: sus conversaciones entran al CRM como las de `CHATWOOT_BANDEJAS_CRM` (lead `whatsapp` con la
 * bandeja en la auditoría, ficha, pipeline), sin IA («Llenar con IA» no se ofrece; el agente no las atiende por
 * `AGENTE_BANDEJAS`) y sin nada hacia Meta (el ejecutor las omite, `meta-capi/ejecutor-meta-capi.ts`).
 */
import { leerBandejasIa } from '../chatwoot-botones/bandejas-ia';

export const CANAL_WHATSAPP = 'Channel::Whatsapp';
export const PROVEEDOR_CLOUD_API = 'whatsapp_cloud';

/** Lo que hace falta de una bandeja de Chatwoot: su id, su canal y su proveedor (`id`, `channel_type`, `provider`). */
export interface BandejaConProveedor {
  id: number;
  canal: string | null | undefined;
  proveedor: string | null | undefined;
}

/**
 * Las líneas fijas: `CHATWOOT_BANDEJAS_CRM` más `CRM_BANDEJAS_IA`. `null` si `CHATWOOT_BANDEJAS_CRM` está vacía o sin ningún
 * id, o si `CRM_BANDEJAS_IA` no se entiende: entonces no hay líneas adicionales. Pura.
 */
export function lineasFijas(entorno: NodeJS.ProcessEnv = process.env): ReadonlySet<number> | null {
  const crudo = (entorno.CHATWOOT_BANDEJAS_CRM ?? '').trim();
  if (!crudo) return null;
  const crm = crudo.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  if (crm.length === 0) return null;
  let ia: string[] | null;
  try {
    ia = leerBandejasIa(entorno.CRM_BANDEJAS_IA);
  } catch {
    return null;
  }
  return new Set([...crm, ...(ia ?? []).map(Number)]);
}

/** ¿Es una línea oficial adicional? `fijas` = `lineasFijas()`. Pura. */
export function esLineaOficialAdicional(b: BandejaConProveedor, fijas: ReadonlySet<number> | null): boolean {
  if (!fijas || !Number.isSafeInteger(b.id) || b.id <= 0) return false;
  return b.canal === CANAL_WHATSAPP && b.proveedor === PROVEEDOR_CLOUD_API && !fijas.has(b.id);
}

/**
 * Cómo se nombra la línea en pantalla: «WhatsApp · <nombre de la bandeja>». Si ya empieza por «WhatsApp» (lo que sugiere
 * el menú al crearla), no se repite. Pura.
 */
export function rotuloLineaOficial(nombre: string | null | undefined): string {
  const limpio = (nombre ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!limpio) return 'WhatsApp';
  if (/^whatsapp\b/i.test(limpio)) return limpio;
  return `WhatsApp · ${limpio}`;
}
