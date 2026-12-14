import { CasosInventario } from './casos-inventario';
import { ControladorInventario } from './controlador-inventario';

/** Lo que `app.module.ts` registra del módulo «Inventario» (166). Usa `BaseDatos` y `Auditor`, que ya registra la aplicación. */
export const CONTROLADORES_INVENTARIO = [ControladorInventario];
export const PROVEEDORES_INVENTARIO = [CasosInventario];
