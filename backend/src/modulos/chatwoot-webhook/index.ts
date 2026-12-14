import { ControladorWebhookChatwoot } from './controlador-chatwoot-webhook';
import { ReceptorWebhookChatwoot } from './receptor-chatwoot';

/**
 * Lo que `app.module.ts` registra del receptor de webhooks de Chatwoot (
 * por etiqueta;). Usa `BaseDatos` y `RegistroReceptorEtiquetas`
 * (este, de `PROVEEDORES_PIPELINE_ASESORAS`).
 */
export const CONTROLADORES_CHATWOOT_WEBHOOK = [ControladorWebhookChatwoot];

export const PROVEEDORES_CHATWOOT_WEBHOOK = [ReceptorWebhookChatwoot];
