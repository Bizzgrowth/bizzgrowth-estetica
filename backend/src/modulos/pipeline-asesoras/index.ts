import { RegistroReceptorEtiquetas } from './acciones-etiqueta';
import { CasosAsesorasChatwoot } from './asesoras-chatwoot';
import { CasosAccionesEtiqueta } from './casos-acciones-etiqueta';
import { CasosAccionesPipeline } from './casos-acciones-pipeline';
import { CasosAutomatizaciones } from './casos-automatizaciones';
import { CasosDisparadores } from './casos-disparadores';
import { ControladorAutomatizaciones } from './controlador-automatizaciones';
import { InterruptoresAutomatizacion } from './interruptores-automatizacion';
import { ControladorDisparadores } from './controlador-disparadores';
import { DatosPorRegla } from './datos-por-regla';
import { MotorDisparadores } from './motor-disparadores';
import { TrabajoVencimientosDisparadores } from './vencimientos-disparadores';
import { CasosEquiposPipeline } from './casos-equipos-pipeline';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';
import { ControladorEquiposAccionesPipeline } from './controlador-equipos-acciones';
import { ControladorPipelineAsesoras } from './controlador-pipeline-asesoras';
import { EjecutorAccionesPipeline, SalidaWebhookPipeline } from './ejecutor-acciones-pipeline';
import { PersonaDeConversacion } from './persona-de-conversacion';
import { PipelineAutomatico } from './pipeline-automatico';
import { EntradaPipelineEstandar } from './pipeline-estandar';

/**
 * Lo que `app.module.ts` registra del pipeline de las asesoras (
 * ). `PersonaDeConversacion` usa `ConsultaChatwoot` y
 * `SelladorBusqueda`, que ya registra `app.module.ts`;
 * `EjecutorAccionesPipeline` usa `SincronizadorChatwoot` y
 * `AdministracionChatwoot`, que también registra (CIERRE).
 */
export const CONTROLADORES_PIPELINE_ASESORAS = [ControladorPipelineAsesoras, ControladorEquiposAccionesPipeline, ControladorDisparadores, ControladorAutomatizaciones];

export const PROVEEDORES_PIPELINE_ASESORAS = [
  PersonaDeConversacion,
  CasosPipelineAsesoras,
  CasosEquiposPipeline,
  CasosAccionesPipeline,
  SalidaWebhookPipeline,
  EjecutorAccionesPipeline,
  // reglas por etiqueta y lo último que llegó al receptor de Chatwoot.
  RegistroReceptorEtiquetas,
  CasosAccionesEtiqueta,
  // PIPELINE-AUTO: coloca a las personas cada 60 s; usa SincronizadorChatwoot (app.module.ts). CRM_PIPELINE_AUTO, apagado.
  PipelineAutomatico,
  // Decisión 1 («Toda conversación entra a la primera etapa»): el lead que crea el agente entra ya en la
  // primera etapa del pipeline estandarizado. Usa LectorChatwoot y SincronizadorChatwoot (app.module.ts).
  EntradaPipelineEstandar,
  // (094): qué usuario de Chatwoot es cada usuario del CRM. Usa AdministracionChatwoot (app.module.ts).
  CasosAsesorasChatwoot,
  // (129): disparadores por mensaje o por condición. El motor usa SincronizadorChatwoot, AdministracionChatwoot y
  // NotasPrivadasChatwoot (app.module.ts). CRM_DISPARADORES, apagado.
  CasosDisparadores,
  MotorDisparadores,
  // «Lleva un tiempo en una etapa»: programa y cancela los plazos en la cola `scheduled` (lo consume el worker).
  TrabajoVencimientosDisparadores,
  // 180: los interruptores que el negocio enciende en el CRM (la variable del servidor frena), «Probar con una persona»
  // y el historial de cada persona.
  InterruptoresAutomatizacion,
  CasosAutomatizaciones,
  // 194: «Cambiar un dato» desde una regla (lista blanca, con auditoría).
  DatosPorRegla,
];
