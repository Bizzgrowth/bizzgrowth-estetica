import { environment } from '../../../../environments/environment';

/**
 * URL de la bandeja de Chatwoot (ADR-015), o `null` si no se puede saber.
 *
 * Si el entorno no la fija, se deduce del dominio del panel: `crm.<dominio>`
 * → `chat.<dominio>` (y `uat-crm.` → `uat-chat.` en el entorno de pruebas), la
 * convención del despliegue. Así el mismo build sirve
 * con ejemplo.test hoy y con el dominio del negocio mañana, sin recompilar.
 */
export function urlChatwoot(
  ubicacion: Pick<Location, 'protocol' | 'host'> | null = globalThis.location ?? null,
  fijada: string | null = environment.chatwootUrl,
): string | null {
  if (fijada) return fijada;
  for (const [crm, chat] of [['crm.', 'chat.'], ['uat-crm.', 'uat-chat.']] as const) {
    if (ubicacion?.host.startsWith(crm)) return `${ubicacion.protocol}//${chat}${ubicacion.host.slice(crm.length)}`;
  }
  return null;
}
