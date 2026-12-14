import type { Provider } from '@angular/core';
import { IaApi, IaHttp } from './ia-api';

/**
 * Quién responde al panel del módulo IA: el backend real. La configuración de
 * compilación `demo-ia` (solo para capturas, nunca en producción) cambia este
 * archivo por `ia-proveedor.demo.ts`, que usa los datos en memoria de `IaFalso`.
 */
export const PROVEEDOR_IA: Provider = { provide: IaApi, useExisting: IaHttp };
