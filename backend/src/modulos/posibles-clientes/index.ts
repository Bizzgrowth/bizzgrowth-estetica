import type { Provider } from '@nestjs/common';
import { CasosPosiblesClientes } from './casos-posibles-clientes';
import { ControladorPosiblesClientes } from './controlador-posibles-clientes';

/**
 * «Clientes › Posibles clientes»: la búsqueda de señales al leer Chatwoot (`CRM_POSIBLES_CLIENTES`,
 * apagada por defecto) y la lista que una persona confirma o descarta. Usa `BaseDatos`, `Cifrador`, `Auditor`,
 * `CasosCrm` y `SincronizadorChatwoot`, que ya registra el módulo.
 */
export const PROVEEDORES_POSIBLES_CLIENTES: Provider[] = [CasosPosiblesClientes];

export const CONTROLADORES_POSIBLES_CLIENTES = [ControladorPosiblesClientes];
