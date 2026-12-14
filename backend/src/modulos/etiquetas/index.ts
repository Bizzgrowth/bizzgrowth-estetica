import { CasosBandeja } from '../bandeja-asesoras/casos-bandeja';
import { ControladorBandeja } from '../bandeja-asesoras/controlador-bandeja';
import { CasosEtiquetas } from './casos-etiquetas';
import { ControladorEtiquetas } from './controlador-etiquetas';
import { SeguimientoNombresEtiquetas } from './nombres-etiquetas';

/**
 * Lo que `app.module.ts` registra de «Gestionar etiquetas». `CasosEtiquetas` usa
 * `BaseDatos`, `Auditor` y `AdministracionChatwoot`, que ya registra `app.module.ts`. Sin interruptor: sin el permiso
 * nadie entra, y sin Chatwoot configurado las rutas responden 502 con el motivo.
 *
 * la «Bandeja de las asesoras» va en el mismo módulo («Etiquetas de Chatwoot», mismo permiso).
 * `CasosBandeja` usa `BaseDatos` y `Auditor`; también lo usa `ControladorBotonesIa` para mandar las listas a Chatwoot.
 */
export const CONTROLADORES_ETIQUETAS = [ControladorEtiquetas, ControladorBandeja];

// las etiquetas renombradas en Chatwoot se renombran en las reglas del CRM (`nombres-etiquetas.ts`).
export const PROVEEDORES_ETIQUETAS = [CasosEtiquetas, CasosBandeja, SeguimientoNombresEtiquetas];
