import { Configuracion } from '../../nucleo/configuracion';
import { EtiquetaDatosMinimos } from './etiqueta-datos-minimos';
import { CasosFichaContacto, ControladorFichaContacto, ETIQUETADOR_DATOS_MINIMOS } from './ficha-contacto';
import { CasosIaContinua, ClienteAgenteIaContinua, CLIENTE_IA_CONTINUA, ControladorIaContinua } from './ia-continua';
import { ClienteAgenteExtraerDatos, CLIENTE_EXTRAER_DATOS } from './llenar-con-ia';
import { OPCIONES_PANEL_CHATWOOT, opcionesPanelChatwoot } from './panel-comun';

/**
 * Frente CHATWOOT-UI: lo que `app.module.ts` registra de «La IA continúa» y de la ficha del panel
 * «Contacto» (ver `panel-comun.ts`). Usan BaseDatos, Auditor, Cifrador, SelladorBusqueda, Configuracion y CasosCrm (la
 * ficha guarda los datos del cliente con su caso de uso), que ya registra `app.module.ts`.
 */
export const CONTROLADORES_PANEL_CHATWOOT = [ControladorIaContinua, ControladorFichaContacto];

export const PROVEEDORES_PANEL_CHATWOOT = [
  { provide: OPCIONES_PANEL_CHATWOOT, inject: [Configuracion], useFactory: (c: Configuracion) => opcionesPanelChatwoot(c.chatwoot) },
  { provide: CLIENTE_IA_CONTINUA, useClass: ClienteAgenteIaContinua },
  // «Llenar con IA» de la ficha (`POST /interno/extraer-datos` del agente).
  { provide: CLIENTE_EXTRAER_DATOS, useClass: ClienteAgenteExtraerDatos },
  CasosIaContinua,
  CasosFichaContacto,
  // Requerimiento 03: la etiqueta `datos-minimos` (CRM_ETIQUETA_DATOS_MINIMOS, apagada por defecto). Usa
  // SincronizadorChatwoot, AdministracionChatwoot, Cifrador y Auditor de `app.module.ts`; la ficha la recibe por el símbolo.
  EtiquetaDatosMinimos,
  { provide: ETIQUETADOR_DATOS_MINIMOS, useExisting: EtiquetaDatosMinimos },
];
