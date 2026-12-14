import type { ClaveMotivoExclusion, EstadoPlantilla, NivelLead } from '@bizzgrowth-crm/contratos';

/**
 * Textos cortos de las pantallas de segmentos, etapas y plantillas (
 * ). Van aquí y no en `es.json` para no tocar el archivo de
 * traducciones compartido en el cierre; el texto largo de cada motivo lo da
 * el servidor.
 */
export const MOTIVO_CORTO: Readonly<Record<ClaveMotivoExclusion, string>> = {
  control: 'Control pendiente',
  noContactar: 'Pidió no recibir mensajes',
  sinConsentimiento: 'Sin consentimiento',
  // autorización comercial por plantilla.
  sinAutorizacionComercial: 'Sin autorización comercial',
  decisionComercial: 'Ya respondió la autorización comercial',
  citaProxima: 'Cita próxima',
  sinResponder: 'Espera respuesta',
  etapa: 'Etapa excluida (compró o asesoría)',
  cliente: 'Ya es cliente',
  // E-P3X: vigente en la lista «ya gestionado».
  yaGestionado: 'Ya atendido por el equipo',
  demostracion: 'Demostración',
};

export const NOMBRE_TEMPERATURA: Readonly<Record<NivelLead, string>> = {
  frio: 'Frío',
  tibio: 'Tibio',
  caliente: 'Caliente',
};

export const NOMBRE_ORIGEN: Readonly<Record<string, string>> = {
  organico: 'Orgánico',
  meta_ads: 'Anuncios de Meta',
  instagram_bio: 'Enlace de Instagram',
  referido: 'Referido',
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  facebook: 'Facebook',
  web: 'Web',
  llamada: 'Llamada',
  otro: 'Otro',
  // los leads de las líneas de WhatsApp conectadas por QR (migración 090).
  whatsapp_qr: 'WhatsApp QR',
};

/** Solo una plantilla aprobada se puede usar en una campaña. */
export function plantillaUsable(estado: EstadoPlantilla): boolean {
  return estado === 'aprobada';
}

//**** envío real de campañas ****//

/** Los cortes del asistente: para ellos sirve el texto de siempre (`CAMPANAS.ENVIO_DETENIDO`). */
export const CORTES_DEL_ASISTENTE: readonly string[] = ['plataforma', 'cuenta', 'canal:whatsapp'];

/** Por qué se paró un envío (`detenidaPor` del servidor, `PARADAS` en `casos-campanas.ts`). */
export const TEXTO_PARADA: Readonly<Record<string, string>> = {
  campana: 'Una persona detuvo el envío de esta campaña.',
  plantilla_no_aprobada: 'Meta ya no tiene aprobada la plantilla. Pulsa «Actualizar estado desde Meta» en Plantillas antes de seguir.',
  plantilla_no_enviable: 'La plantilla no se puede enviar por esta línea de WhatsApp: revisa sus variables, encabezado o botones.',
  configuracion: 'Al envío le falta configuración y no salió nada más. Revisa la línea de WhatsApp en Conexiones.',
  tope_diario: 'Se alcanzó el tope de mensajes de hoy para esta campaña: lo pendiente sale otro día.',
  fuera_de_ventana: 'Se cerró el horario de envío: lo pendiente sale en el próximo.',
  frecuencia: 'Algunas personas ya recibieron otra campaña hoy: les llega otro día (un contacto comercial por día).',
  siguiente_lote: 'Lote enviado: pulsa «Enviar campaña» para el siguiente.',
  fallos_seguidos: 'Varios mensajes seguidos fallaron y el envío se pausó. Revisa los fallos antes de reanudar.',
  en_otro_envio: 'Hay mensajes en curso o sin confirmar: revisa el detalle antes de volver a enviar.',
  // prerrequisito 4.
  presupuesto: 'Se alcanzó el límite de mensajes de campaña de este mes; los envíos siguen el mes próximo.',
  // cada plantilla sale por la bandeja (línea) de su WABA.
  plantilla_otra_bandeja: 'La plantilla es de otra línea de WhatsApp: Meta no la tiene aprobada para la línea de campañas. Usa una plantilla de esa línea.',
};

/** Texto de una parada que el servidor no explicó con un código conocido. */
export function textoParada(codigo: string): string {
  return TEXTO_PARADA[codigo] ?? 'Envío pausado. Revisa el detalle de la campaña antes de volver a enviar.';
}

/** Lo que dice la pantalla cuando el envío está apagado. El negocio no lo enciende desde el panel: se dice tal cual. */
export const ENVIO_APAGADO_PANTALLA =
  'Puedes escribir y aprobar campañas, pero no sale ningún mensaje. Lo enciendes arriba, en «Enviar las campañas por WhatsApp».';

/** Lo mismo cuando el servidor lo frena: el negocio no lo puede encender. */
export const ENVIO_FRENADO_PANTALLA =
  'Está apagado desde el servidor por seguridad: puedes escribir y aprobar campañas, pero no sale ningún mensaje.';

/** Lo que dice la pantalla cuando el envío está encendido pero le falta configuración y el motivo del servidor es técnico. */
export const ENVIO_SIN_CONFIGURAR_PANTALLA =
  'Falta terminar la conexión con WhatsApp, así que no sale ningún mensaje. Su estado se ve en Conexiones; mientras tanto puedes escribir y aprobar campañas.';

//**** por qué queda fuera, en palabras del negocio ****//

/**
 * Una frase de ayuda por motivo, debajo de cada cifra de «quedan fuera» antes
 * de aprobar. Solo los motivos en los que el negocio puede hacer algo o que
 * se prestan a confusión; el texto largo de cada motivo lo da el servidor.
 */
export const AYUDA_MOTIVO: Readonly<Partial<Record<ClaveMotivoExclusion, string>>> = {
  sinAutorizacionComercial:
    'Aún no aceptan recibir novedades. Envíales primero la campaña de autorización (plantilla «dd_autorizacion_novedades_v1»): a quien responda «Sí, acepto» le llegarán las siguientes.',
  decisionComercial: 'Ya respondieron a la autorización («Sí, acepto» o «No, gracias»): no se les vuelve a preguntar.',
  sinConsentimiento:
    'No han aceptado el tratamiento de sus datos por WhatsApp: no reciben campañas comerciales. La campaña de autorización sí les llega.',
  sinResponder: 'Escribieron hace menos de un día y esperan respuesta: no se les manda nada comercial hasta que les contesten.',
  noContactar: 'Pidieron no recibir mensajes (por ejemplo, escribieron BAJA).',
  etapa: 'Ya compraron o tienen asesoría (etapas excluidas de la campaña).',
};

//**** cómo funciona, en corto, y textos sin tecnicismos ****//

/** El horario en que salen las campañas (Ley 2300 de 2023; lo aplica el servidor, `VENTANA_LEGAL`). */
export const HORARIO_ENVIO = 'lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, nunca domingos ni festivos';

/** «¿Cómo funciona?» de Campañas: los pasos, de la promoción a la respuesta. */
export const PASOS_CAMPANAS: readonly string[] = [
  'Si la campaña anuncia una oferta, créala primero en «Promociones»: es lo único que la IA confirma.',
  'Escribe la campaña con una plantilla aprobada por Meta y elige a quién va (una lista o un grupo de clientes).',
  'Pulsa «Ver a quién le llega»: verás cuántas personas quedan fuera y por qué (sin autorización, pidieron no recibir mensajes, esperan respuesta…).',
  'Otra persona la revisa y la aprueba: nadie aprueba lo que escribió.',
  `Al enviarla sale sola, poco a poco y solo en el horario permitido (${HORARIO_ENVIO}). Puedes pausarla cuando quieras.`,
  'Las respuestas llegan a la línea de WhatsApp del negocio y la IA contesta sabiendo qué campaña recibió cada persona.',
];

/** «Cómo se usa» de Campañas, a la vista: crear, a quién le llega, aprobar y enviar. */
export const PASOS_CORTOS_CAMPANAS: readonly string[] = [
  'Si la campaña anuncia una oferta, créala primero en «Promociones».',
  'Pulsa «Nueva campaña», elige una plantilla aprobada por Meta y a quién va.',
  'Pulsa «Ver a quién le llega»: verás cuántas personas la reciben y quiénes quedan fuera. Otra persona la revisa y pulsa «Aprobar».',
  'Pulsa «Enviar campaña»: sale sola, poco a poco y en horario permitido. Las respuestas llegan a la línea de WhatsApp y las atiende la IA.',
];

/** «¿Cómo funciona?» de «Cargar base a Chatwoot». */
export const PASOS_CARGA_BASE: readonly string[] = [
  'Subes tu lista (Excel o CSV) y cada persona queda en Chatwoot con su conversación en la línea que elijas.',
  'No se le envía nada a nadie por WhatsApp: las conversaciones quedan en espera.',
  'Si ya les mandaste una campaña por fuera del CRM, pega el texto: queda como nota privada en cada conversación.',
  'Cuando la persona escribe, la IA o las asesoras siguen la conversación sabiendo qué le llegó.',
  'La carga sigue sola y puedes pausarla o cancelar lo que falta cuando quieras.',
];

/**
 * ¿Es un texto técnico (nombres de variables de configuración, como `CHATWOOT_TOKEN_ENVIO`)? Entonces no se le
 * enseña tal cual al negocio: va en «Detalles», para quien configura el CRM.
 */
export function esTecnico(texto: string | null | undefined): boolean {
  return /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/.test(texto ?? '');
}

/** los estados que se filtran en la lista de campañas (mismos nombres que la tarjeta). */
export const ESTADOS_FILTRO_CAMPANAS: readonly { clave: string; nombre: string }[] = [
  { clave: 'borrador', nombre: 'Borrador' },
  { clave: 'en_revision', nombre: 'En revisión' },
  { clave: 'aprobada', nombre: 'Aprobada' },
  { clave: 'programada', nombre: 'Programada' },
  { clave: 'enviada', nombre: 'Enviada' },
  { clave: 'rechazada', nombre: 'Devuelta' },
  { clave: 'cancelada', nombre: 'Cancelada' },
];
