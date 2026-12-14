import { CasosPromptAgente } from './casos-prompt-agente';
import { ClienteAgentePrompt } from './cliente-agente-prompt';
import { ControladorPromptAgente } from './controlador-prompt-agente';

/**
 * Lo que `app.module.ts` registra del prompt del agente: la ruta
 * `GET /api/prompt-agente` y su cliente del agente. Usa `BaseDatos` y
 * `Configuracion`, que ya registra `app.module.ts`.
 */
export const CONTROLADORES_PROMPT_AGENTE = [ControladorPromptAgente];

export const PROVEEDORES_PROMPT_AGENTE = [CasosPromptAgente, ClienteAgentePrompt];
