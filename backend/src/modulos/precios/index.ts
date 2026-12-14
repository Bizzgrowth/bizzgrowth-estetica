import { CasosPrecios } from './casos-precios';
import { ControladorPreciosServicio } from './controlador-precios';

/**
 * Lo que `app.module.ts` registra de los precios por servicio (
 * F-PRECIOS). La cotización interna se retiró (sin ruta ni caso
 * de uso; las tablas `cotizaciones` y `cotizacion_lineas` quedan sin uso). No
 * envía nada fuera del CRM: no lleva interruptor.
 */
export const CONTROLADORES_PRECIOS = [ControladorPreciosServicio];

export const PROVEEDORES_PRECIOS = [CasosPrecios];
