import { AsistenteDocumental, CLIENTE_ASISTENTE_DOCUMENTAL, ClienteAgenteDocumental, ControladorAsistenteDocumental } from './asistente-documental';
import { BusquedaDocumental } from './busqueda-documental';
import { CasosDocumental } from './casos-documental';
import { CasosVencimientos } from './casos-vencimientos';
import { ChatwootEnvioDocumental, CHATWOOT_DOCUMENTAL } from './chatwoot-envio-documental';
import { ControladorDocumental } from './controlador-documental';
import { ControladorEnlaceAgente, ControladorEnlaceDocumento, ControladorEnvioDocumental } from './controlador-envio-documental';
import { CasosEnvioDocumental, ENTORNO_ENVIO_DOCUMENTAL } from './envio-documental';
import { CasosLecturaAsistente } from './lectura-asistente';
import { ENVIO_DOCUMENTAL_FICHA } from './puerto-envio-ficha';
import { CONVERSACIONES_PERSONA } from './puerto-conversaciones-persona';
import { CasosConversaciones } from '../crm/casos-conversaciones';
import { TrabajoAlarmasDocumentales } from './trabajo-alarmas';
import { TrabajoTextoDocumental } from './trabajo-texto';

/**
 * Lo que `app.module.ts` registra de la gestión documental (P7; 
 * frente E-P7). Usa `BaseDatos`, `Auditor`, `Configuracion` y
 * `NotasPrivadasChatwoot` (de `PROVEEDORES_VIGILANCIA_TRASPASOS`), que ya
 * registra `app.module.ts`.
 *
 * Interruptores (apagados por defecto): `CRM_ALARMAS_DOCUMENTALES` (el trabajo
 * programado de alarmas, en el worker) y `CRM_DOCUMENTAL_CHATWOOT_CONVERSACION`
 * (la nota interna de cada aviso en esa conversación de Chatwoot).
 *
 * El asistente de documentos («Preguntar a la IA») se enciende en «Inteligencia artificial › Asistente de documentos»
 * (apagado por defecto) y le pregunta al agente por la red interna (`AGENTE_IA_URL`, `AGENTE_TOKEN_SERVICIO`). Su
 * controlador va primero: `GET /documentos/asistente` no debe caer en `GET /documentos/:id`.
 *
 * La lectura del texto de los PDF y Word (`TrabajoTextoDocumental`) corre en el worker (o en `todo`) sin interruptor:
 * todo ocurre en el servidor del CRM, sin servicios externos.
 *
 * «Enviar por chat» (`CasosEnvioDocumental`, 193): el documento le llega al cliente como un enlace que vence
 * (`/api/d/<código>`, público), armado con `CRM_PANEL_URL` y enviado por Chatwoot. Sus rutas van antes que las de
 * `ControladorDocumental`.
 */
export const CONTROLADORES_DOCUMENTAL = [
  ControladorAsistenteDocumental,
  ControladorEnvioDocumental,
  ControladorEnlaceAgente,
  ControladorEnlaceDocumento,
  ControladorDocumental,
];

export const PROVEEDORES_DOCUMENTAL = [
  CasosVencimientos,
  CasosDocumental,
  BusquedaDocumental,
  TrabajoAlarmasDocumentales,
  TrabajoTextoDocumental,
  CasosLecturaAsistente,
  AsistenteDocumental,
  { provide: CLIENTE_ASISTENTE_DOCUMENTAL, useClass: ClienteAgenteDocumental },
  CasosEnvioDocumental,
  // «Enviar documento» de la ficha de Chatwoot usa el mismo caso de uso (por símbolo: la ficha no lo importa).
  { provide: ENVIO_DOCUMENTAL_FICHA, useExisting: CasosEnvioDocumental },
  // «Enviar por chat» del panel comprueba que la conversación es de la persona elegida.
  { provide: CONVERSACIONES_PERSONA, useExisting: CasosConversaciones },
  { provide: CHATWOOT_DOCUMENTAL, useClass: ChatwootEnvioDocumental },
  { provide: ENTORNO_ENVIO_DOCUMENTAL, useValue: process.env },
];
