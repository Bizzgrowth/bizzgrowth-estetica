export * from './errores';
export * from './modelo';
export * from './permisos';
// UN-ROL: una cuenta, un rol; la lista que se ofrece y lo que trae cada uno.
export * from './roles-de-cuenta';
export * from './validar';
export * from './agente-interno';
export * from './conversaciones';
export * from './pipeline-asesoras';
// CIERRE respuestas de la IA y correcciones.
export * from './respuestas-ia';
// CIERRE segmentos, exclusión por etapa y plantillas de WhatsApp.
export * from './campanas-segmentos';
export * from './plantillas-whatsapp';
// F-PRECIOS: reglas de precio por servicio. La cotización interna se retiró.
export * from './precios';
// calendario propio de la IA en el CRM; contrato de la API del agente y del panel.
export * from './agenda-ia';
// reglas de la Agenda de la IA por servicio (duración, días, horas y profesionales).
export * from './agenda-ia-reglas';
// E-P7: gestión documental (P7): repositorio propio, vencimientos y alarmas, búsqueda y log de accesos.
export * from './documental';
// Documentos › «Enviar por chat»: el documento le llega al cliente como un enlace que vence.
export * from './documentos-por-chat';
// E-P2E: confirmación de la cita por el profesional y avisos de agenda a recepción.
export * from './confirmacion-profesional';
// E-P3X: lista de exclusión «ya gestionado», reversible y exportable con hash.
export * from './ya-gestionado';
// E-P3L: panel de leads por temperatura, antigüedad y estado de SLA (solo lectura).
export * from './panel-leads';
// Requerimiento 02 del negocio: catálogo de etiquetas de Chatwoot desde el CRM (etiqueta:administrar).
export * from './etiquetas';
// CATALOGO-AGENTE: lo que el agente sabe de servicios y del negocio, desde el CRM.
export * from './catalogo-agente';
// el material que la IA puede enviar (PDF, enlaces del negocio e imágenes), por confirmar y apagado al cargarlo.
export * from './material-agente';
// AGENDA-CALENDARIO: calendario Día/Semana, bloqueos por profesional, estado visual de la cita y validación al agendar.
export * from './agenda-calendario';
// MODULO-IA: categoría «Inteligencia artificial»: borrador y publicada, lo que recibe el agente y transparencia.
export * from './modulo-ia';
// los datos de la persona para agendar, una sola lista (ficha de Chatwoot, IA y agente).
export * from './datos-agendar';
// DASHBOARD-METRICAS: cifras y gráficas del Dashboard por periodo (7/14/30 días) en una sola respuesta.
export * from './metricas-dashboard';
// PROMOCIONES: promociones con interruptor, fechas, servicio del catálogo y descripción; el agente solo conoce las vigentes.
export * from './promociones';
// TRAZABILIDAD: historial de accesos (CRM y Chatwoot) y contexto de las acciones delicadas.
export * from './accesos';
// «Cargar base a Chatwoot» y la nota de campaña que reconoce el agente.
export * from './carga-base';
export * from './lista-leads';
// pasar un lead a cliente sin digitar, el disparador de etapa y la carga de clientes.
export * from './clientes-carga';
// la bandeja de las asesoras de Chatwoot configurada desde el CRM (listas, orden y ficha abierta).
export * from './bandeja-asesoras';
// Instagram y Facebook: mensajes directos por Chatwoot y respuestas a comentarios por palabra clave.
export * from './redes-sociales';
// (lista única fila 17): disparadores por mensaje o por condición, que el negocio arma sola.
export * from './disparadores';
// «Posibles clientes» desde Chatwoot, que una persona confirma o descarta.
export * from './posibles-clientes';
// (lista única fila 30): Supervisión dice por qué un chat no tiene a una persona.
export * from './sin-asignar';
// código de seguridad obligatorio por rol, con fecha y aviso previo, desde el panel.
export * from './politica-mfa';
export * from './seudonimizar-datos';
// el módulo «Conexiones»: WhatsApp (las líneas de Chatwoot y la API oficial), Facebook e Instagram.
export * from './conexiones';
// la aplicación de Meta y las cuentas de Facebook e Instagram, de punta a punta desde el CRM.
export * from './conexiones-meta';
// conectores de la copia externa en Google Cloud (formulario corto, «Probar conexión»).
export * from './conectores';
// Conversiones en Google Ads (Data Manager API): la fila «Google Ads» de «Conexiones».
export * from './google-ads';
// 162: los correos que reciben los avisos del monitoreo de la plataforma, editables en «Conexiones».
export * from './avisos-plataforma';
// «Rendimiento de la IA» en Supervisión: % atendido solo por la IA y comparativo con las asesoras.
export * from './rendimiento-ia';
// alertas al turno, lista de espera de cupos y bienvenida por anuncio (apagadas por defecto).
export * from './previsibles-turno';
// los números de los atajos de la bandeja de Chatwoot, contados en una llamada al CRM.
export * from './conteos-atajos';
// «Agendadas hoy» en Supervisión: el reporte de asesorías agendadas que el contact center arma a mano.
export * from './agendadas';
// 171: tareas con fecha por lead o cliente («Para hoy») y seguimiento a quien no asistió.
export * from './tareas-contacto';
// 166: módulo «Inventario» (productos con registro, de uso controlado e insumos, por bodega y lote).
export * from './inventario';
// Pagos y órdenes: topes, tipos y el comprobante (los mismos en la API y en el panel).
export * from './pagos-ordenes';
// 183: «Anonimizar cliente» (la palabra de confirmación, el motivo y lo que responde la API).
export * from './anonimizar-cliente';
// 180: automatizaciones del pipeline desde el CRM (interruptores, historial por persona, probar con una persona, recetas).
export * from './automatizaciones-pipeline';
// Respuestas rápidas de Chatwoot editadas en el CRM y publicadas solas en Chatwoot (migración 184).
export * from './respuestas-rapidas';
// Saldo y consumo de los proveedores de pago y el umbral «Avisarme cuando baje de X» (migración 189).
export * from './saldos-proveedores';
// 191: «Indicadores de gestión» en Supervisión y el resumen semanal por correo.
export * from './indicadores-gestion';
// 195: interruptores del negocio (lo que se encendía solo en el servidor, ahora en la pantalla de cada módulo).
export * from './interruptores';
// Auditoría: qué eventos son solo consultas (el filtro «Cambios / Consultas»).
export * from './auditoria-consultas';
// Etiquetas de Chatwoot sin pisarse: el candado por conversación que comparten el CRM y el agente.
export * from './etiquetas-chatwoot';
