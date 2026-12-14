import { NotasPrivadasChatwoot } from './notas-privadas';
import { VigilanciaTraspasos } from './vigilancia-traspasos';

/**
 * Lo que `app.module.ts` registra de la vigilancia de traspasos.
 * Usa `SincronizadorChatwoot`, `LectorChatwoot`, `AdministracionChatwoot`,
 * `Auditor`, `BaseDatos` y `Configuracion`, que ya registra `app.module.ts`.
 * Sin controlador: no expone rutas. Apagada por defecto (`CRM_VIGILANCIA_TRASPASOS`).
 */
export const PROVEEDORES_VIGILANCIA_TRASPASOS = [NotasPrivadasChatwoot, VigilanciaTraspasos];
