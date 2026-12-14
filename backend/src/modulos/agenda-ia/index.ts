import type { Provider } from '@nestjs/common';
import { CasosAgendaIa, EFECTOS_CONFIRMAR_AGENDA_IA, RELOJ_AGENDA_IA, type RelojAgendaIa } from './casos-agenda-ia';
import { ControladorAgendaIaAgente, ControladorAgendaIaPanel } from './controlador-agenda-ia';
import { EfectosConfirmacionAgendaIa } from './efectos-confirmacion-agenda-ia';
import { CasosReglasServicioAgendaIa, ControladorReglasServicioAgendaIa } from './reglas-servicio-agenda-ia';
import { TrabajoCaducidadAgendaIa } from './trabajo-caducidad-agenda-ia';

/**
 * Lo que `app.module.ts` registra del calendario propio de la IA (;
 * ). No envía nada fuera del CRM: el interruptor es
 * `agenda_ia_ajustes.activo` (apagado por defecto, se enciende en el panel).
 * Usa `BaseDatos`, `Auditor` y `GuardiaServicio` (con `Configuracion`), que ya
 * registra el módulo.
 *
 * al confirmar la IA una reserva, `cita-agendada` en
 * Chatwoot y el llenado de la ficha (`EfectosConfirmacionAgendaIa`), cada uno
 * con su interruptor del `.env`, apagados por defecto. Usa
 * `AdministracionChatwoot`, `Colas` y `CasosFichaContacto` si están (los trae
 * `app.module.ts`).
 */
// «Reglas de la agenda de la IA › Por servicio» (días, horas, duración y profesionales; agenda-ia:administrar).
export const CONTROLADORES_AGENDA_IA = [ControladorAgendaIaAgente, ControladorAgendaIaPanel, ControladorReglasServicioAgendaIa];

const reloj: RelojAgendaIa = () => new Date();

export const PROVEEDORES_AGENDA_IA: Provider[] = [
  { provide: RELOJ_AGENDA_IA, useValue: reloj },
  CasosAgendaIa,
  // las reglas por servicio (usa BaseDatos y Auditor).
  CasosReglasServicioAgendaIa,
  // caducidad de las apartadas cada 15 min (cola `scheduled`); usa Colas, que ya registra el módulo.
  TrabajoCaducidadAgendaIa,
  // efectos de una confirmación de la IA (CRM_AGENDA_IA_CITA_AGENDADA y CRM_AGENDA_IA_LLENAR_FICHA).
  EfectosConfirmacionAgendaIa,
  { provide: EFECTOS_CONFIRMAR_AGENDA_IA, useExisting: EfectosConfirmacionAgendaIa },
];
