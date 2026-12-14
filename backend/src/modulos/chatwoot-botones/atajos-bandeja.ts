import { ajustesPorDefecto, atajosParaChatwoot, type AtajoBandeja } from '../bandeja-asesoras/catalogo-vistas';

/**
 * los «atajos» de la bandeja de Chatwoot, debajo de los filtros, cada uno con su número; los pinta
 * `frontend-crm/public/chatwoot/botones-ia.js` (sección 10).
 *
 * ya no es una lista fija. El catálogo vive en `bandeja-asesoras/catalogo-vistas.ts` y el negocio
 * elige en el CRM cuáles se ven, su nombre, su explicación, su orden y los minutos de «Sin responder»
 * (`bandeja-asesoras/casos-bandeja.ts`). Esto queda para lo propuesto (sin nada guardado o sin base).
 */
export type { AtajoBandeja };

/** Lo propuesto por el CRM, sin nada guardado. La temperatura, solo con `CRM_ETIQUETAS_TEMPERATURA=encendido`. */
export function atajosDeLaBandeja(entorno: NodeJS.ProcessEnv = process.env): AtajoBandeja[] {
  return atajosParaChatwoot(ajustesPorDefecto(), entorno);
}
