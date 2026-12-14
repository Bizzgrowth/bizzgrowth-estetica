import type { Provider } from '@angular/core';
import { IaApi } from './ia-api';
import { IaFalso } from './ia-falso';

/**
 * SOLO PARA CAPTURAS Y DEMOSTRACIÓN SIN BACKEND: la configuración de
 * compilación `demo-ia` (angular.json) pone este archivo en lugar de
 * `ia-proveedor.ts`. La categoría responde con los datos inventados de
 * `IaFalso`, en memoria. Nunca va en producción.
 */
export const PROVEEDOR_IA: Provider = { provide: IaApi, useClass: IaFalso };
