import { CasosPromociones } from './casos-promociones';
import { CasosBienvenidaAnuncio, ControladorBienvenidaAnuncioAgente, ControladorBienvenidaAnuncioPanel } from './bienvenida-anuncio';
import { ControladorPromociones, ControladorPromocionesAgenteInterno } from './controlador-promociones';

/**
 * Lo que `app.module.ts` registra del módulo «Promociones». Usa `BaseDatos`, `Auditor`, `Cifrador`, `SelladorBusqueda`, `Configuracion` (el código de la promoción) y
 * `CuentaDelAgente` (módulo IA), que ya registra la aplicación. No envía nada fuera del CRM.
 */
export const CONTROLADORES_PROMOCIONES = [ControladorPromociones, ControladorPromocionesAgenteInterno, ControladorBienvenidaAnuncioPanel, ControladorBienvenidaAnuncioAgente];

export const PROVEEDORES_PROMOCIONES = [CasosPromociones, CasosBienvenidaAnuncio];
