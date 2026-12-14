import type { Provider } from '@nestjs/common';
import { CasosYaGestionado, TrabajoYaGestionado } from './casos-ya-gestionado';
import { ControladorYaGestionado } from './controlador-ya-gestionado';

/**
 * Lo que `app.module.ts` registra de la lista de exclusión «ya gestionado»
 * Usa `BaseDatos`, `Cifrador`,
 * `SelladorBusqueda`, `Auditor` y `Colas`, que ya registra el módulo. No sale
 * del CRM: la exportación es un archivo que descarga una persona.
 */
export const CONTROLADORES_YA_GESTIONADO = [ControladorYaGestionado];

export const PROVEEDORES_YA_GESTIONADO: Provider[] = [CasosYaGestionado, TrabajoYaGestionado];
