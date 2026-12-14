import { CasosRespuestasRapidas } from './casos-respuestas-rapidas';
import { ControladorRespuestasRapidas } from './controlador-respuestas-rapidas';
import { SincronizadorRespuestasRapidas } from './sincronizador-respuestas-rapidas';

/**
 * Respuestas rápidas de Chatwoot editadas en el CRM (184). Usa BaseDatos, Auditor, AdministracionChatwoot (crea, cambia
 * y borra respuestas predefinidas en Chatwoot) y Colas (cola `integrations` y la vuelta de cada hora en `scheduled`).
 */
export const CONTROLADORES_RESPUESTAS_RAPIDAS = [ControladorRespuestasRapidas];
export const PROVEEDORES_RESPUESTAS_RAPIDAS = [SincronizadorRespuestasRapidas, CasosRespuestasRapidas];
