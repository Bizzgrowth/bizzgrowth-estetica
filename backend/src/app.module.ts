import { randomUUID } from 'crypto';
import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CasosAjustes } from './modulos/ajustes/casos-ajustes';
import { CasosExportacion } from './modulos/ajustes/casos-exportacion';
import { CasosAgenda } from './modulos/agenda/casos-agenda';
import { CasosCalendario } from './modulos/agenda/casos-calendario';
import { CasosReasignacion } from './modulos/agenda/casos-reasignacion';
import { CasosProfesionalesAgenda } from './modulos/agenda/casos-profesionales-agenda';
import { CasosConfirmaciones } from './modulos/agenda/casos-confirmaciones';
import { TrabajosAgenda } from './modulos/agenda/trabajos-agenda';
import { CasosAgenteInterno } from './modulos/interno/casos-agente-interno';
import { AltaDesdeChatwoot } from './modulos/interno/alta-desde-chatwoot';
import { ConsultaChatwoot } from './modulos/chatwoot-app/consulta-chatwoot';
import { GuardiaServicio } from './nucleo/guardia-servicio';
import { CasosConversaciones } from './modulos/crm/casos-conversaciones';
import { CasosCrm } from './modulos/crm/casos-crm';
import { CasosAnonimizarCliente } from './modulos/crm/anonimizar-cliente';
import { SincronizadorChatwoot } from './modulos/crm/sincronizador-chatwoot';
import { AtribucionAnuncios } from './modulos/crm/atribucion-anuncios';
import { CasosCuentas } from './modulos/cuentas/casos-cuentas';
import {
  ControladorAgenda,
  ControladorAjustes,
  ControladorAuditoria,
  ControladorConfirmaciones,
  ControladorConversaciones,
  ControladorExportacion,
  ControladorCuentas,
  ControladorProfesionales,
  ControladorLeads,
  ControladorClientes,
  ControladorOrdenes,
  ControladorPagos,
  ControladorServicios,
  ControladorMfa,
  ControladorRoles,
  ControladorAgente,
  ControladorReglasAgente,
  ControladorPerfil,
  ControladorRestablecer,
  ControladorCampanas,
  ControladorKillSwitch,
  ControladorPanelEjecutivo,
  ControladorProtocolos,
  ControladorRouting,
  ControladorSalud,
  ControladorScoring,
  ControladorSesion,
  ControladorUsuarios,
  ControladorInternoAgente,
} from './modulos/http/controladores';
import { MensajeriaSimulada, PagosSimulados } from './integraciones/mocks';
import { AdministracionChatwoot, MensajeriaChatwoot } from './integraciones/chatwoot';
import { ControladorFrenoEtiquetas, EtiquetasTemperatura } from './modulos/crm/etiquetas-temperatura';
import { TemperaturaDesdeEtiquetas } from './modulos/crm/temperatura-desde-etiquetas';
import { AsignacionDesdeChatwoot } from './modulos/crm/asignacion-desde-chatwoot';
import { ControladorRepartoLineas, RepartoLineas } from './modulos/crm/reparto-lineas';
import { CasosAsesoraLead } from './modulos/crm/asesora-del-lead';
import { ControladorAsesoraLead } from './modulos/crm/controlador-asesora-lead';
import { ControladorTareasContacto } from './modulos/crm/controlador-tareas-contacto';
import { CasosTareasContacto } from './modulos/crm/casos-tareas-contacto';
import { LectorChatwoot } from './integraciones/lector-chatwoot';
import { conTraza, trazaDePeticion } from './nucleo/traza';
import {
  PROVEEDOR_MENSAJERIA,
  PROVEEDOR_PAGOS,
} from './integraciones/puertos';
import { CasosIdentidad } from './modulos/identidad/casos-identidad';
import { CasosMfa } from './modulos/identidad/casos-mfa';
import { CasosPoliticaMfa } from './modulos/identidad/casos-politica-mfa';
import { CasosPerfil } from './modulos/identidad/casos-perfil';
import { CasosOrdenes } from './modulos/ordenes/casos-ordenes';
import { CasosPagos } from './modulos/pagos/casos-pagos';
import { CasosRoles } from './modulos/identidad/casos-roles';
import { CasosAgente } from './modulos/agente/casos-agente';
import { CasosReglasAgente } from './modulos/agente/casos-reglas';
import { CasosRestablecer } from './modulos/identidad/casos-restablecer';
import { CasosProtocolos } from './modulos/protocolos/casos-protocolos';
import { CasosCampanas } from './modulos/supervision/casos-campanas';
import { CasosKillSwitch } from './modulos/supervision/casos-kill-switch';
import { CasosPanelEjecutivo } from './modulos/supervision/casos-panel-ejecutivo';
import { CasosSaludPublica } from './modulos/supervision/salud-publica';
// (lista única fila 30): por qué un chat no tiene a una persona, en Supervisión.
import { CasosSinAsignar, ControladorSinAsignar } from './modulos/supervision/sin-asignar';
import { CasosAgendadas, ControladorAgendadas } from './modulos/supervision/agendadas';
import { CasosEnvioAgendadas, ControladorEnvioAgendadas } from './modulos/supervision/envio-agendadas';
import { CasosIndicadoresGestion, ControladorIndicadoresGestion } from './modulos/supervision/indicadores-gestion';
import { CasosReporteSemanal, ControladorReporteSemanal } from './modulos/supervision/reporte-semanal';
import { CasosRendimientoIa, ControladorRendimientoIa } from './modulos/supervision/casos-rendimiento-ia';
import { CasosRouting } from './modulos/scoring/casos-routing';
import { CasosScoring } from './modulos/scoring/casos-scoring';
import { TrabajosSla } from './modulos/scoring/trabajos-sla';
// Recálculo periódico del puntaje (sustituye al botón «Recalcular» del Pipeline; CRM_RECALCULO_PERIODICO, apagado por defecto).
import { TrabajoRecalculoPeriodico } from './modulos/scoring/recalculo-periodico';
import { Auditor } from './nucleo/auditor';
import { BaseDatos } from './nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from './nucleo/cifrador';
import { Colas } from './nucleo/colas';
import { Configuracion } from './nucleo/configuracion';
import { GuardiaAcceso } from './nucleo/guardia';
import { HasherContrasena } from './nucleo/hasher';
import { Limitador, claveDelLimite } from './nucleo/limitador';
import { Migrador } from './nucleo/migrador';
import { Semilla } from './nucleo/semilla';
import { Tokens } from './nucleo/tokens';
import { CONTROLADORES_PIPELINE_ASESORAS, PROVEEDORES_PIPELINE_ASESORAS } from './modulos/pipeline-asesoras';
import { CONTROLADORES_INTERRUPTORES, PROVEEDORES_INTERRUPTORES } from './modulos/interruptores';
// CIERRE indicadores de atención por quién responde y por servicio.
// CIERRE respuestas de la IA y correcciones.
import { CONTROLADORES_RESPUESTAS_IA, PROVEEDORES_RESPUESTAS_IA } from './modulos/agente';
// CIERRE segmentos y exclusión por etapa de las campañas, y plantillas de WhatsApp.
import { CasosCampanasSegmentos } from './modulos/supervision/casos-campanas-segmentos';
import { ControladorCampanasSegmentos } from './modulos/supervision/controlador-campanas-segmentos';
import { CONTROLADORES_PLANTILLAS_WHATSAPP, PROVEEDORES_PLANTILLAS_WHATSAPP } from './modulos/plantillas-whatsapp';
// envío real de campañas detrás de CRM_ENVIO_CAMPANAS (apagado por defecto).
import { CasosEnvioCampanas } from './modulos/supervision/casos-envio-campanas';
import { TrabajoEnvioCampanas } from './modulos/supervision/trabajo-envio-campanas';
import { proveedoresEntregasCampanas } from './modulos/supervision/trabajo-entregas-campanas';
import { ControladorEnvioCampanas } from './modulos/supervision/controlador-envio-campanas';
import { proveedoresEnvioCampanasVivos } from './modulos/supervision/envio-campanas';
// baja de las campañas por palabra clave en WhatsApp (lee lo que escribe la persona en Chatwoot; no envía nada).
import { proveedoresBajasCampanas } from './modulos/supervision/campanas-baja';
// autorización comercial por plantilla («Sí, acepto» / «No, gracias»); lee lo que responde la persona en Chatwoot, no envía nada.
import { CasosAutorizacionComercial } from './modulos/supervision/campanas-autorizacion';
// receptor firmado de los webhooks de cuenta de Chatwoot para las acciones por etiqueta.
import { CONTROLADORES_CHATWOOT_WEBHOOK, PROVEEDORES_CHATWOOT_WEBHOOK } from './modulos/chatwoot-webhook';
// el prompt del agente en el panel y en Chatwoot (solo lectura; GET /api/prompt-agente, ia:gestionar).
import { CONTROLADORES_PROMPT_AGENTE, PROVEEDORES_PROMPT_AGENTE } from './modulos/prompt-agente';
// aviso a supervisión cuando un traspaso de la IA lleva 15 min sin respuesta de una persona (CRM_VIGILANCIA_TRASPASOS, apagado).
import { PROVEEDORES_VIGILANCIA_TRASPASOS } from './modulos/vigilancia-traspasos';
// estado, saldo y cambio de las claves de API del servidor; el CRM solo cifra con la llave pública.
import { CONTROLADORES_CLAVES_API, PROVEEDORES_CLAVES_API } from './modulos/claves-api';
// conectores de copia externa.
import { CONTROLADORES_CONECTORES, PROVEEDORES_CONECTORES } from './modulos/conectores-servicios';
import { CONTROLADORES_MERCADO_PAGO, PagosMercadoPago, PROVEEDORES_MERCADO_PAGO } from './modulos/mercadopago';
// R3 F-CAPI (abierta): «cita-agendada» en Chatwoot → Schedule a la API de conversiones de Meta (CRM_META_CAPI, apagado).
import { PROVEEDORES_META_CAPI } from './modulos/meta-capi';
// Conversiones en Google Ads (Data Manager API): fila «Google Ads» de «Conexiones» y su cola (198). Apagado por defecto.
import { CONTROLADORES_GOOGLE_ADS, PROVEEDORES_GOOGLE_ADS } from './modulos/google-ads';
// F-PRECIOS: reglas de precio por servicio («Servicios», acción reservada servicio:administrar, nunca por canal automático). La cotización interna se retiró.
import { CONTROLADORES_PRECIOS, PROVEEDORES_PRECIOS } from './modulos/precios';
// «IA de WhatsApp», el apagado general desde el menú de Chatwoot (CRM_INTERRUPTORES_IA, vacía = apagado).
import { CONTROLADORES_BOTONES_IA, PROVEEDORES_BOTONES_IA } from './modulos/chatwoot-botones';
// (CHATWOOT-UI): «La IA continúa» (CRM_IA_CONTINUA) y la ficha del panel «Contacto» (CRM_FICHA_CHATWOOT), apagados por defecto.
import { CONTROLADORES_PANEL_CHATWOOT, PROVEEDORES_PANEL_CHATWOOT } from './modulos/chatwoot-botones/panel';
// «Pipeline» en el menú de Conversaciones de Chatwoot (CRM_PIPELINE_CHATWOOT, apagado por defecto).
import { CONTROLADORES_PIPELINE_CHATWOOT, PROVEEDORES_PIPELINE_CHATWOOT } from './modulos/pipeline-chatwoot';
// calendario propio de la IA (panel /api/agenda-ia y agente /api/interno/agente/agenda-ia; apagado en la base).
import { CONTROLADORES_AGENDA_IA, PROVEEDORES_AGENDA_IA } from './modulos/agenda-ia';
// alertas al turno y lista de espera (apagadas por defecto).
import { CONTROLADORES_PREVISIBLES, PROVEEDORES_PREVISIBLES } from './modulos/previsibles';
// E-P7 (P7): documentos y vencimientos, alarmas (CRM_ALARMAS_DOCUMENTALES, apagado), búsqueda y log de accesos.
import { CONTROLADORES_DOCUMENTAL, PROVEEDORES_DOCUMENTAL } from './modulos/documental';
// E-P2E: confirmación del profesional y avisos de agenda (CRM_CONFIRMACION_PROFESIONAL, apagado).
import { CONTROLADORES_CONFIRMACION_PROFESIONAL, PROVEEDORES_CONFIRMACION_PROFESIONAL } from './modulos/agenda/confirmacion-profesional';
// E-P3X: lista de exclusión «ya gestionado» (marcado automático apagado con CRM_EXCLUSION_YA_GESTIONADO).
import { CONTROLADORES_YA_GESTIONADO, PROVEEDORES_YA_GESTIONADO } from './modulos/ya-gestionado';
// E-P3L: panel de leads por temperatura, antigüedad y estado de SLA (solo lectura, lead:leer).
import { CONTROLADORES_PANEL_LEADS, PROVEEDORES_PANEL_LEADS } from './modulos/scoring/controlador-panel-leads';
// E-P5M: medición por campaña (reactivación, citas reagendadas y ROI); registro de respuestas apagado (CRM_METRICAS_CAMPANAS_RESPUESTAS).
import { ControladorMetricasCampanas } from './modulos/supervision/controlador-campanas-metricas';
import { proveedoresMetricasCampanas } from './modulos/supervision/respuestas-campanas';
// embudo de la IA de WhatsApp en Dirección (solo lectura, panel:ejecutivo).
// Requerimiento 02 del negocio: catálogo de etiquetas de Chatwoot desde el CRM (etiqueta:administrar).
import { CONTROLADORES_ETIQUETAS, PROVEEDORES_ETIQUETAS } from './modulos/etiquetas';
// «Instagram y Facebook» (pantalla del CRM y receptor de los avisos de Meta de comentarios).
import { CONTROLADORES_REDES, PROVEEDORES_REDES } from './modulos/redes-sociales';
// el módulo «Conexiones» (WhatsApp, Facebook e Instagram desde el CRM; conexiones:administrar).
import { CONTROLADORES_CONEXIONES, PROVEEDORES_CONEXIONES } from './modulos/conexiones';
// CATALOGO-AGENTE: lo que el agente sabe de servicios y del negocio, desde el CRM.
import { CONTROLADORES_CATALOGO_AGENTE, CONTROLADORES_MATERIAL_AGENTE, PROVEEDORES_CATALOGO_AGENTE, PROVEEDORES_MATERIAL_AGENTE } from './modulos/catalogo-agente';
// MODULO-IA: categoría «Inteligencia artificial».
import { CONTROLADORES_MODULO_IA, PROVEEDORES_MODULO_IA } from './modulos/modulo-ia';
// Respuestas rápidas de Chatwoot editadas en el CRM y publicadas solas en Chatwoot (184).
import { CONTROLADORES_RESPUESTAS_RAPIDAS, PROVEEDORES_RESPUESTAS_RAPIDAS } from './modulos/respuestas-rapidas';
// Promociones: el negocio las gestiona; el agente solo lee las encendidas y vigentes.
import { CONTROLADORES_PROMOCIONES, PROVEEDORES_PROMOCIONES } from './modulos/promociones';
// 166: módulo «Inventario» (bodegas, productos, movimientos, existencias, alertas y arqueos).
import { CONTROLADORES_INVENTARIO, PROVEEDORES_INVENTARIO } from './modulos/inventario';
// TRAZABILIDAD: historial de accesos, pestaña «Accesos» y avisos del panel de Chatwoot.
import { CONTROLADORES_TRAZABILIDAD, PROVEEDORES_TRAZABILIDAD } from './modulos/trazabilidad';
// DASHBOARD-METRICAS: cifras y gráficas del Dashboard por periodo en una sola respuesta (solo lectura).
import { CONTROLADORES_METRICAS_DASHBOARD, PROVEEDORES_METRICAS_DASHBOARD } from './modulos/metricas-dashboard/controlador-metricas-dashboard';
// «Cargar base a Chatwoot» y la nota de campaña (CRM_CARGA_BASE, apagado por defecto).
import { CONTROLADORES_CARGA_BASE, PROVEEDORES_CARGA_BASE } from './modulos/carga-base';
// «Cargar clientes» desde un Excel o CSV, en segundo plano y por lotes.
import { CONTROLADORES_CARGA_CLIENTES, PROVEEDORES_CARGA_CLIENTES } from './modulos/carga-clientes';
// «Posibles clientes» desde Chatwoot y las demostraciones de M4.
import { CONTROLADORES_POSIBLES_CLIENTES, PROVEEDORES_POSIBLES_CLIENTES } from './modulos/posibles-clientes';

@Module({
  controllers: [
    ControladorSalud,
    ControladorSesion,
    ControladorMfa,
    ControladorUsuarios,
    ControladorRoles,
    ControladorCuentas,
    ControladorClientes,
    ControladorLeads,
    // asignar la asesora de un lead desde el panel (antes que nada con `leads/:id`).
    ControladorAsesoraLead,
    // 171: tareas con fecha por lead o cliente y la lista «Para hoy» (lead:leer, cliente:leer).
    ControladorTareasContacto,
    ControladorConversaciones,
    ControladorServicios,
    ControladorProfesionales,
    ControladorAgenda,
    ControladorConfirmaciones,
    ControladorPagos,
    ControladorOrdenes,
    ControladorAjustes,
    ControladorAuditoria,
    ControladorExportacion,
    ControladorScoring,
    ControladorRouting,
    ControladorProtocolos,
    ControladorKillSwitch,
    ControladorCampanas,
    ControladorPanelEjecutivo,
    ControladorSinAsignar,
    ControladorRepartoLineas,
    // (adenda): /api/ejecutivo/etiquetas-temperatura (panel:ejecutivo), el freno de las etiquetas en Supervisión.
    ControladorFrenoEtiquetas,
    // GET /api/ejecutivo/rendimiento-ia (panel:ejecutivo; solo lectura).
    ControladorRendimientoIa,
    // «Agendadas hoy»: GET /api/ejecutivo/agendadas (panel:ejecutivo; solo lectura).
    ControladorAgendadas,
    // «Agendadas hoy» por correo (182): GET|PUT /api/ejecutivo/agendadas/envio (panel:ejecutivo) y el trabajo de cada hora.
    ControladorEnvioAgendadas,
    ControladorIndicadoresGestion,
    ControladorReporteSemanal,
    ControladorAgente,
    ControladorReglasAgente,
    ControladorPerfil,
    ControladorRestablecer,
    ControladorInternoAgente,
    // Pipeline de las asesoras: tablero, etapas editables y Dashboard App.
    ...CONTROLADORES_PIPELINE_ASESORAS,
    // 195: los interruptores del negocio en la pantalla de cada módulo.
    ...CONTROLADORES_INTERRUPTORES,
    // CIERRE respuestas de la IA, marcas y cola de correcciones.
    ...CONTROLADORES_RESPUESTAS_IA,
    // CIERRE segmentos y etapas excluidas de las campañas; plantillas de WhatsApp (MEJORAS_PLANTILLAS_META).
    ControladorCampanasSegmentos,
    ...CONTROLADORES_PLANTILLAS_WHATSAPP,
    // estado del interruptor, detalle por envío y kill switch por campaña.
    ControladorEnvioCampanas,
    // POST /api/webhooks/chatwoot-etiquetas (firma HMAC de Chatwoot; CRM_ACCIONES_ETIQUETA).
    ...CONTROLADORES_CHATWOOT_WEBHOOK,
    // GET /api/prompt-agente (lee GET /interno/prompt del agente con AGENTE_TOKEN_SERVICIO).
    ...CONTROLADORES_PROMPT_AGENTE,
    // GET /api/claves-api y POST /api/claves-api/solicitudes (ia:gestionar + segundo factor).
    ...CONTROLADORES_CLAVES_API,
    // F-PRECIOS: /api/precios-servicio (servicio:administrar).
    ...CONTROLADORES_PRECIOS,
    // GET/POST /api/chatwoot-botones/interruptores (sesión de Chatwoot en X-Cw-*; cambiar, solo administradores de Chatwoot).
    ...CONTROLADORES_BOTONES_IA,
    ...CONTROLADORES_PANEL_CHATWOOT,
    // GET /api/chatwoot-botones/pipeline, GET …/:id/tablero y POST …/:id/mover (sesión de Chatwoot en X-Cw-*; reglas del panel).
    ...CONTROLADORES_PIPELINE_CHATWOOT,
    // /api/agenda-ia/* (agenda-ia:ver, con las reservas; agenda-ia:administrar, sus reglas) y /api/interno/agente/agenda-ia/* (token de servicio).
    ...CONTROLADORES_AGENDA_IA,
    ...CONTROLADORES_PREVISIBLES,
    // E-P7: /api/documentos/** (documento:leer|cargar|administrar; log con auditoria:leer|exportar).
    ...CONTROLADORES_DOCUMENTAL,
    // /api/conexiones/copia-externa y /api/conexiones/avisos-plataforma (162) (conexiones:administrar) y /api/interno/respaldo/* (token de servicio).
    ...CONTROLADORES_CONECTORES,
    // Mercado Pago: /api/conectores/mercadopago (conexiones:administrar) y POST /api/webhooks/mercadopago (firma x-signature).
    ...CONTROLADORES_MERCADO_PAGO,
    ...CONTROLADORES_GOOGLE_ADS,
    // E-P2E: /api/confirmaciones/profesional (cita:leer), /api/agenda/avisos
    // (cita:leer) y /api/interno/profesional/respuesta (token de servicio y remitente = profesional).
    ...CONTROLADORES_CONFIRMACION_PROFESIONAL,
    // E-P3X: /api/exclusiones/ya-gestionado (campana:leer).
    ...CONTROLADORES_YA_GESTIONADO,
    // E-P3L: GET /api/scoring/panel-leads (lead:leer; alcance completo con panel:ejecutivo).
    ...CONTROLADORES_PANEL_LEADS,
    // E-P5M: GET /api/metricas-campanas y GET /api/metricas-campanas/:id (panel:ejecutivo; solo lectura).
    ControladorMetricasCampanas,
    // Requerimiento 02: /api/etiquetas (etiqueta:administrar): listar, crear, ver usos y eliminar con confirmación.
    ...CONTROLADORES_ETIQUETAS,
    ...CONTROLADORES_REDES,
    ...CONTROLADORES_CONEXIONES,
    // CATALOGO-AGENTE: /api/interno/agente/catalogo/{buscar,indice} y /api/interno/agente/negocio (token del agente, solo lectura);
    // /api/catalogo-agente/* (panel: servicio:* y agente:*); /api/interno/catalogo-agente/carga/* (CRM_TOKEN_CARGA_CATALOGO).
    ...CONTROLADORES_CATALOGO_AGENTE,
    ...CONTROLADORES_MATERIAL_AGENTE,
    ...CONTROLADORES_MODULO_IA,
    ...CONTROLADORES_RESPUESTAS_RAPIDAS,
    ...CONTROLADORES_PROMOCIONES,
    ...CONTROLADORES_INVENTARIO,
    // TRAZABILIDAD: /api/accesos (auditoria:accesos) y /api/chatwoot-botones/traza/* (sesión de Chatwoot).
    ...CONTROLADORES_TRAZABILIDAD,
    // DASHBOARD-METRICAS: GET /api/panel/metricas?dias=7|14|30 (cliente:leer, el del módulo Dashboard; cada sección con su permiso, null sin él).
    ...CONTROLADORES_METRICAS_DASHBOARD,
    // /api/carga-base/* (campana:leer para ver; campana:administrar para revisar, ponerla en marcha, pausarla y cancelarla).
    ...CONTROLADORES_CARGA_BASE,
    ...CONTROLADORES_CARGA_CLIENTES,
    // /api/posibles-clientes (cliente:leer y, en el caso, lead:leer).
    ...CONTROLADORES_POSIBLES_CLIENTES,
  ],
  providers: [
    Configuracion,
    BaseDatos,
    Colas,
    Limitador,
    Cifrador,
    SelladorBusqueda,
    HasherContrasena,
    Tokens,
    Auditor,
    Semilla,
    Migrador,
    { provide: APP_GUARD, useClass: GuardiaAcceso },
    CasosIdentidad,
    CasosMfa,
    // la política del código de seguridad por rol, que decide el negocio en «Usuarios».
    CasosPoliticaMfa,
    CasosRoles,
    CasosCuentas,
    CasosCrm,
    // «Anonimizar cliente» (cliente:anonimizar): usa AdministracionChatwoot y SincronizadorChatwoot para borrar sus contactos en Chatwoot.
    CasosAnonimizarCliente,
    // Conversaciones de WhatsApp leídas de Chatwoot (frente A, demo).
    LectorChatwoot,
    SincronizadorChatwoot,
    // CRM-ANUNCIO: el anuncio de clic a WhatsApp del lead, de lo que lee el sincronizador (CRM_ATRIBUCION_ANUNCIOS, apagado por defecto).
    AtribucionAnuncios,
    CasosConversaciones,
    CasosAgenda,
    // AGENDA-CALENDARIO: calendario Día/Semana y bloqueos por profesional.
    CasosCalendario,
    // profesionales con o sin usuario del CRM («Agenda › Horario de los profesionales»).
    CasosProfesionalesAgenda,
    CasosConfirmaciones,
    // Al bloquear la agenda de un profesional: sus citas en ese tiempo, a quién pasarlas y el aviso al cliente.
    CasosReasignacion,
    TrabajosAgenda,
    CasosAgenteInterno,
    GuardiaServicio,
    CasosAjustes,
    CasosExportacion,
    CasosPagos,
    CasosOrdenes,
    CasosScoring,
    CasosRouting,
    TrabajosSla,
    // Cada hora, en la API (no en el worker: usa la foto de Chatwoot en memoria); candado de PostgreSQL entre instancias.
    TrabajoRecalculoPeriodico,
    CasosProtocolos,
    CasosKillSwitch,
    CasosCampanas,
    CasosPanelEjecutivo,
    // la salud pública que mira el monitor externo (las mismas sondas del semáforo, con su caché de 30 s).
    CasosSaludPublica,
    CasosSinAsignar,
    CasosRendimientoIa,
    CasosAgendadas,
    CasosEnvioAgendadas,
    CasosIndicadoresGestion,
    CasosReporteSemanal,
    CasosAgente,
    CasosReglasAgente,
    CasosPerfil,
    CasosRestablecer,
    // Lectura de una conversación de Chatwoot con el token del CRM: la usan el pipeline de las asesoras,
    // los botones del panel, las respuestas de la IA y el retorno a Meta. (Nació con la Ficha CRM, quitada.)
    ConsultaChatwoot,
    // Administración de Chatwoot con CHATWOOT_TOKEN: etiquetas.
    AdministracionChatwoot,
    // Temperatura del lead como etiqueta en Chatwoot (opción 2; CRM_ETIQUETAS_TEMPERATURA).
    EtiquetasTemperatura,
    // la etiqueta frio/tibio/caliente que pone una asesora es una temperatura a mano (la usa el receptor del webhook).
    TemperaturaDesdeEtiquetas,
    // decisión 3 («El CRM crea la ficha»): abre o identifica a quien escribe en las bandejas del CRM
    // sin depender de la IA, por el camino del alta del agente. CRM_ALTA_DESDE_CHATWOOT, apagado por defecto.
    AltaDesdeChatwoot,
    // (094): la asesora asignada en Chatwoot pasa a leads.asignado_a (con el vínculo de «Asesoras en Chatwoot»).
    AsignacionDesdeChatwoot,
    RepartoLineas,
    // asignar o reasignar desde el panel; con conversación, en Chatwoot.
    CasosAsesoraLead,
    CasosTareasContacto,
    // Pipeline de las asesoras. Usa ConsultaChatwoot (modulos/chatwoot-app).
    ...PROVEEDORES_PIPELINE_ASESORAS,
    // 195: lo que el negocio enciende en el CRM (la variable del servidor frena), en memoria para los motores.
    ...PROVEEDORES_INTERRUPTORES,
    // CIERRE usa SincronizadorChatwoot y LectorChatwoot de las conversaciones.
    ...PROVEEDORES_RESPUESTAS_IA,
    // CIERRE segmentos y etapas excluidas de las campañas; plantillas de WhatsApp (MEJORAS_PLANTILLAS_META).
    CasosCampanasSegmentos,
    ...PROVEEDORES_PLANTILLAS_WHATSAPP,
    // el envío real, vivo: el negocio lo enciende en Campañas (195; CRM_ENVIO_CAMPANAS frena). Apagado, no envía.
    ...proveedoresEnvioCampanasVivos(),
    CasosEnvioCampanas,
    // el envío completo en segundo plano de las campañas en marcha (proceso de la API; apagado, no se programa).
    TrabajoEnvioCampanas,
    // pregunta a Chatwoot si cada mensaje de campaña le llegó a la persona (proceso de la API; CRM_ENTREGAS_CAMPANAS=apagado lo apaga).
    ...proveedoresEntregasCampanas(),
    // LISTA_BAJA (CRM_BAJA_CAMPANAS_*) y CasosBajasCampanas, que escucha al SincronizadorChatwoot.
    ...proveedoresBajasCampanas(),
    // CasosAutorizacionComercial escucha al SincronizadorChatwoot (respuestas con botón a la plantilla de autorización).
    CasosAutorizacionComercial,
    // receptor de Chatwoot; usa RegistroReceptorEtiquetas de PROVEEDORES_PIPELINE_ASESORAS.
    ...PROVEEDORES_CHATWOOT_WEBHOOK,
    // el caso y el cliente del agente (AGENTE_IA_URL, por defecto http://agente-ia:4100).
    ...PROVEEDORES_PROMPT_AGENTE,
    // vigilancia de traspasos sin respuesta (nota privada, etiqueta sin-respuesta, auditoría); apagada por defecto.
    ...PROVEEDORES_VIGILANCIA_TRASPASOS,
    // sin CRM_CLAVES_LLAVE_PUBLICA el formulario queda apagado; usa CasosMfa, Auditor y BaseDatos.
    ...PROVEEDORES_CLAVES_API,
    ...PROVEEDORES_CONECTORES,
    ...PROVEEDORES_MERCADO_PAGO,
    // R3 F-CAPI: ejecutor de los envíos a Meta (041) y su salida https; usa ConsultaChatwoot, BaseDatos y Configuracion.
    ...PROVEEDORES_META_CAPI,
    ...PROVEEDORES_GOOGLE_ADS,
    // F-PRECIOS: CasosPrecios; usa BaseDatos y Auditor, no sale del CRM.
    ...PROVEEDORES_PRECIOS,
    // las líneas de CRM_INTERRUPTORES_IA y la cuenta de Chatwoot del CRM (CHATWOOT_TOKEN, administración).
    ...PROVEEDORES_BOTONES_IA,
    ...PROVEEDORES_PANEL_CHATWOOT,
    // CRM_PIPELINE_CHATWOOT y CRM_PIPELINE_CHATWOOT_EQUIPOS; usa CasosPipelineAsesoras, SincronizadorChatwoot y BaseDatos.
    ...PROVEEDORES_PIPELINE_CHATWOOT,
    // CasosAgendaIa y su reloj; usa BaseDatos, Auditor y GuardiaServicio. No sale del CRM.
    ...PROVEEDORES_AGENDA_IA,
    ...PROVEEDORES_PREVISIBLES,
    // E-P7: casos documentales y el trabajo de alarmas (usa NotasPrivadasChatwoot de PROVEEDORES_VIGILANCIA_TRASPASOS).
    ...PROVEEDORES_DOCUMENTAL,
    // E-P2E: CasosConfirmacionProfesional y su trabajo cada 5 min; usa CasosAgenda, Colas y PROVEEDOR_MENSAJERIA.
    ...PROVEEDORES_CONFIRMACION_PROFESIONAL,
    // E-P3X: CasosYaGestionado y su trabajo programado; usan BaseDatos, Cifrador, SelladorBusqueda, Auditor y Colas.
    ...PROVEEDORES_YA_GESTIONADO,
    // E-P3L: CasosPanelLeads; usa BaseDatos, Cifrador y CasosScoring. No escribe nada.
    ...PROVEEDORES_PANEL_LEADS,
    // E-P5M: OPCIONES_METRICAS_CAMPANAS, CasosMetricasCampanas y RegistroRespuestasCampanas (escucha al SincronizadorChatwoot solo encendido).
    ...proveedoresMetricasCampanas(),
    // Requerimiento 02: CasosEtiquetas; usa BaseDatos, Auditor y AdministracionChatwoot (crea y borra etiquetas en Chatwoot).
    ...PROVEEDORES_ETIQUETAS,
    ...PROVEEDORES_REDES,
    ...PROVEEDORES_CONEXIONES,
    ...PROVEEDORES_CATALOGO_AGENTE,
    ...PROVEEDORES_MATERIAL_AGENTE,
    ...PROVEEDORES_MODULO_IA,
    ...PROVEEDORES_RESPUESTAS_RAPIDAS,
    ...PROVEEDORES_PROMOCIONES,
    ...PROVEEDORES_INVENTARIO,
    // TRAZABILIDAD: RegistroAccesos, CasosAccesos y TrabajosAccesos (retención de 12 meses; inicios de sesión de Chatwoot, opcional).
    ...PROVEEDORES_TRAZABILIDAD,
    // DASHBOARD-METRICAS: CasosMetricasDashboard; usa BaseDatos y CasosScoring. No escribe nada.
    ...PROVEEDORES_METRICAS_DASHBOARD,
    // CasosCargaBase, su trabajo en segundo plano (proceso de la API) y el conector de Chatwoot; usa SincronizadorChatwoot (solo lectura).
    ...PROVEEDORES_CARGA_BASE,
    ...PROVEEDORES_CARGA_CLIENTES,
    // CasosPosiblesClientes (escucha al SincronizadorChatwoot solo con CRM_POSIBLES_CLIENTES=encendido).
    ...PROVEEDORES_POSIBLES_CLIENTES,
    // Integraciones externas. Hoy apuntan a los conectores simulados porque
    // el cliente aún no entrega credenciales; cuando lleguen, se sustituye la
    // clase aquí y nada más: la lógica de negocio depende del puerto, no de
    // la implementación.
    MensajeriaSimulada,
    MensajeriaChatwoot,
    PagosSimulados,
    // Mensajería: Chatwoot real si hay credenciales, simulador si no.
    //
    // La decisión se toma aquí, al arrancar, y no dentro del conector: así
    // el resto del CRM nunca pregunta cuál está activo, y conectar Chatwoot
    // en el servidor es poner tres variables de entorno y reiniciar, sin
    // tocar una línea de código.
    {
      provide: PROVEEDOR_MENSAJERIA,
      inject: [Configuracion, MensajeriaChatwoot, MensajeriaSimulada],
      useFactory: (
        configuracion: Configuracion,
        real: MensajeriaChatwoot,
        simulada: MensajeriaSimulada,
      ) => (configuracion.chatwoot ? real : simulada),
    },
    // Pagos: Mercado Pago real si su fila de «Conexiones» está encendida y conectada; apagada, la pasarela simulada.
    { provide: PROVEEDOR_PAGOS, useExisting: PagosMercadoPago },
  ],
})
export class AppModule implements NestModule {
  constructor(
    private readonly limitador: Limitador,
    private readonly tokens: Tokens,
  ) {}

  /** el id de la persona de un token de acceso válido, o `null` (para `claveDelLimite`). */
  private usuarioDelToken(token: string): string | null {
    try {
      return this.tokens.leerAcceso(token).sub;
    } catch {
      return null;
    }
  }

  configure(consumidor: MiddlewareConsumer): void {
    consumidor
      .apply(
        (
          peticion: {
            solicitudId?: string;
            ip?: string;
            path?: string;
            url?: string;
            method?: string;
            originalUrl?: string;
            socket?: { remoteAddress?: string };
            headers?: Record<string, string | string[] | undefined>;
          },
          respuesta: {
            setHeader(nombre: string, valor: string): void;
            status(codigo: number): { json(cuerpo: unknown): void };
          },
          siguiente: () => void,
        ) => {
          peticion.solicitudId = randomUUID();
          respuesta.setHeader('X-Solicitud-Id', peticion.solicitudId);

          // Límite de peticiones (por persona o por IP del cliente: `claveDelLimite`). Las rutas de sesión llevan un tope mucho menor
          // porque son las que reciben la fuerza bruta de contraseñas.
          const origen = peticion.ip ?? peticion.socket?.remoteAddress ?? 'desconocido';
          // Se usa originalUrl y no path: Nest monta el middleware bajo el
          // prefijo global, así que `path` llega recortado a «/» y cualquier
          // comparación por ruta fallaría en silencio.
          const ruta = peticion.originalUrl ?? peticion.url ?? '';
          // QA: renovar el token (`/api/sesion/refresco`) no es un intento de contraseña: exige un refresco
          // válido (secreto aleatorio y rotatorio) y no comparte el tope de 10 por minuto e IP del inicio de sesión, que con
          // varias asesoras tras la misma IP de la sede se agotaba al vencer los tokens y sacaba al login.
          const esAutenticacion =
            peticion.method === 'POST' && ruta.startsWith('/api/sesion') && !ruta.startsWith('/api/sesion/refresco');

          // Los webhooks quedan fuera del límite por IP, y no es una
          // concesión: es que el límite nunca fue una defensa aquí.
          //
          // Chatwoot entrega siempre desde la misma IP, así que su canal de
          // datos competía por la cuota de un navegador. Al sembrar 70
          // conversaciones se agotaron los 100/min y el CRM devolvió 429 a 62
          // entregas. Chatwoot trata el 429 como trabajo hecho —no reintenta,
          // no encola— de modo que tres conversaciones no llegaron nunca y
          // otras tres quedaron con el historial incompleto, sin un solo error
          // a la vista.
          //
          // Lo que protege esta ruta es la firma HMAC, que verifica quién
          // llama en vez de contar cuántas veces: un atacante sin el secreto no
          // pasa del 401, y el emisor legítimo no se estrangula por tener
          // mucho que entregar.
          //
          // La API interna (ADR-018) tampoco: la llama un solo servicio desde
          // una sola IP, autenticado con su token, y una ráfaga de WhatsApp
          // son tantas llamadas como mensajes.
          const esWebhook = ruta.startsWith('/api/webhooks/') || ruta.startsWith('/api/interno/');

          // por persona con sesión y, sin ella, por la IP del cliente (no la del nginx del panel).
          const clave = esWebhook ? origen : claveDelLimite(peticion.headers ?? {}, origen, esAutenticacion, token => this.usuarioDelToken(token));

          if (!esWebhook && !this.limitador.permitir(clave, esAutenticacion)) {
            // QA: lo que de verdad falta para que se abra la ventana, no 60 fijos: el panel espera eso y reintenta.
            respuesta.setHeader('Retry-After', String(this.limitador.segundosParaReintentar(clave, esAutenticacion)));
            respuesta.status(429).json({
              codigo: 'demasiadas_peticiones',
              mensaje: 'Demasiadas peticiones. Espera un momento.',
              detalles: [],
              solicitudId: peticion.solicitudId,
            });
            return;
          }
          if (!esWebhook) {
            respuesta.setHeader(
              'X-RateLimit-Restantes',
              String(this.limitador.restantes(clave, esAutenticacion)),
            );
          }
          // TRAZABILIDAD: la red, el navegador y la marca del dispositivo de quien pide, para la auditoría y el
          // historial de accesos (`nucleo/traza.ts`). Los webhooks y la API interna no los hace una persona: sin traza.
          if (esWebhook) {
            siguiente();
            return;
          }
          conTraza(trazaDePeticion(peticion.headers ?? {}, origen), siguiente);
        },
      )
      .forRoutes('*');
  }
}
