import type { Provider } from '@nestjs/common';
import { CasosAlertasTurno, ControladorAlertasTurnoAgente, ControladorAlertasTurnoPanel, RELOJ_PREVISIBLES, type RelojPrevisibles } from './alertas-turno';
import { CasosListaEspera, ControladorListaEsperaAgente, ControladorListaEsperaPanel } from './lista-espera';

/**
 * alertas al turno y lista de espera de cupos. Todo apagado por defecto (tablas de la 145). Usa
 * `BaseDatos`, `Auditor`, `GuardiaServicio`, `Configuracion`, `AdministracionChatwoot`, `NotasPrivadasChatwoot`,
 * `PROVEEDOR_MENSAJERIA`, `Colas` y `CasosAgendaIa`, que ya registra la aplicación. La bienvenida por anuncio vive en el módulo «Promociones».
 */
export const CONTROLADORES_PREVISIBLES = [ControladorAlertasTurnoPanel, ControladorAlertasTurnoAgente, ControladorListaEsperaPanel, ControladorListaEsperaAgente];

const reloj: RelojPrevisibles = () => new Date();
export const PROVEEDORES_PREVISIBLES: Provider[] = [{ provide: RELOJ_PREVISIBLES, useValue: reloj }, CasosAlertasTurno, CasosListaEspera];
