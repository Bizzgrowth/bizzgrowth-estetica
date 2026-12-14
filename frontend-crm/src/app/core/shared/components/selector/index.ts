import { GrupoOpcionesComponent, OpcionSelectorComponent } from './opcion-selector.component';
import { SelectorComponent } from './selector.component';

export { GrupoOpcionesComponent, OpcionSelectorComponent } from './opcion-selector.component';
export { SelectorComponent, OPCIONES_PARA_BUSCAR } from './selector.component';

/** Lo que una pantalla importa para usar el desplegable del panel: `imports: [...SELECTOR_CRM]`. */
export const SELECTOR_CRM = [SelectorComponent, OpcionSelectorComponent, GrupoOpcionesComponent] as const;
