import { BuscadorClientesIa } from './busqueda-cliente-ia';
import { CasosRespuestasIa } from './casos-respuestas-ia';
import { CasosRespuestasIaChatwoot } from './casos-respuestas-ia-chatwoot';
import { ControladorRespuestasIa } from './controlador-respuestas-ia';
import { ControladorRespuestasIaChatwoot } from './controlador-respuestas-ia-chatwoot';

/**
 * Lo que `app.module.ts` registra de «Respuestas de la IA» (
 * /008). `CasosRespuestasIa` usa `SincronizadorChatwoot` y
 * `LectorChatwoot`, que ya registra `app.module.ts` para las conversaciones.
 *
 * la Dashboard App de Chatwoot (`/api/respuestas-ia/chatwoot`)
 * usa además `ConsultaChatwoot` (`modulos/chatwoot-app/`), que también registra
 * `app.module.ts`.
 *
 * 31B: la búsqueda por cliente (`BuscadorClientesIa`) usa `Cifrador`
 * y `SelladorBusqueda`, que también registra `app.module.ts`.
 */
export const CONTROLADORES_RESPUESTAS_IA = [ControladorRespuestasIa, ControladorRespuestasIaChatwoot];

export const PROVEEDORES_RESPUESTAS_IA = [CasosRespuestasIa, CasosRespuestasIaChatwoot, BuscadorClientesIa];
