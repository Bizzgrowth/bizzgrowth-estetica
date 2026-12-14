import { CasosCatalogoAgente } from './casos-catalogo-agente';
import { ControladorCargaCatalogoAgente, ControladorCatalogoAgenteInterno, ControladorCatalogoAgentePanel } from './controlador-catalogo-agente';
import { CasosMaterialAgente } from './casos-material';
import { ControladorCargaMaterial, ControladorMaterialAgenteInterno, ControladorMaterialAgentePanel } from './controlador-material';
import { ConfiguracionCargaCatalogo, GuardiaCargaCatalogo } from './guardia-carga';

/**
 * Lo que `app.module.ts` registra del catálogo del agente (CATALOGO-AGENTE). No envía nada fuera del
 * CRM. La carga queda cerrada si no está `CRM_TOKEN_CARGA_CATALOGO`.
 */
export const CONTROLADORES_CATALOGO_AGENTE = [ControladorCatalogoAgenteInterno, ControladorCatalogoAgentePanel, ControladorCargaCatalogoAgente];

export const PROVEEDORES_CATALOGO_AGENTE = [CasosCatalogoAgente, ConfiguracionCargaCatalogo, GuardiaCargaCatalogo];

/** el material que la IA puede enviar y los borradores de promoción de la carga (migración 134). */
export const CONTROLADORES_MATERIAL_AGENTE = [ControladorMaterialAgenteInterno, ControladorMaterialAgentePanel, ControladorCargaMaterial];
export const PROVEEDORES_MATERIAL_AGENTE = [CasosMaterialAgente];
