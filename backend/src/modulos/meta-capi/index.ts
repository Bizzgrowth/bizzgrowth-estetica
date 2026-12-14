import { EjecutorMetaCapi, SalidaPaginaNegocio } from './ejecutor-meta-capi';
import { LectorMensajesChatwoot } from './mensajes-chatwoot';
import { ProbadorMetaCapi } from './prueba-meta-capi';
import { RetornoMetaCapiChatwoot } from './retorno-chatwoot';

/**
 * Lo que `app.module.ts` registra de la API de conversiones de Meta (
 * abierta; R3 F-CAPI, migraciones 041 y 051). Usa `BaseDatos`,
 * `Configuracion` y `ConsultaChatwoot`, que ya registra `app.module.ts`, y su
 * propio lector de mensajes de Chatwoot (el clic del anuncio). Sin
 * controlador: no expone rutas; lo encola el receptor de Chatwoot (035).
 * Apagado por defecto (`CRM_META_CAPI`).
 *
 * El retorno a Chatwoot (`capi_ok`, `capi_duplicado`, `capi_error` y la nota
 * del error; decisión) usa además `AdministracionChatwoot` y
 * `NotasPrivadasChatwoot`, que también registra `app.module.ts`. Sin migración.
 *
 * `ProbadorMetaCapi`, el botón «Probar» de cada línea en «Conexiones» (lo llama `CasosConexiones`).
 */
export const PROVEEDORES_META_CAPI = [SalidaPaginaNegocio, LectorMensajesChatwoot, EjecutorMetaCapi, RetornoMetaCapiChatwoot, ProbadorMetaCapi];
