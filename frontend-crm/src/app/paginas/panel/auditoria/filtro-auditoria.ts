import type { EventoAuditoriaVista } from '@bizzgrowth-crm/contratos';

/**
 * Filtros de la pantalla «Auditoría» (rediseño).
 *
 * Las fechas van al servidor (`GET /api/auditoria?desde=&hasta=`, días de
 * el negocio, los dos incluidos) porque el servidor devuelve como mucho 200
 * eventos: filtrar fechas sobre esos 200 escondería todo lo anterior. Buscar
 * y recurso se aplican en el navegador sobre lo que llegó.
 *
 * Son funciones puras para probarlas sin montar la pantalla.
 */
export interface FiltroAuditoria {
  busqueda: string;
  /** Vacío = todos los recursos. */
  recurso: string;
}

/** Sin tildes ni mayúsculas: «sesion» encuentra «sesión». */
export function plano(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * El día que eligió la persona en el calendario, como AAAA-MM-DD.
 *
 * El calendario de Material entrega la medianoche local del día marcado: se
 * leen año, mes y día locales (no `toISOString`, que en hora del negocio adelantaría la
 * fecha a UTC). Ese día se envía al servidor como día del negocio.
 */
export function diaElegido(fecha: Date | null | undefined): string | null {
  if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) return null;
  return [
    fecha.getFullYear(),
    String(fecha.getMonth() + 1).padStart(2, '0'),
    String(fecha.getDate()).padStart(2, '0'),
  ].join('-');
}

/**
 * Quién hizo la acción, siempre como una persona legible: «Ana Pérez · ana@negocio.co» (del CRM), «Chatwoot: Laura»
 * (desde Chatwoot), «La IA» o «El sistema». Sin nombre (la persona ya no existe): «Persona eliminada».
 */
export function quienHizo(
  evento: Pick<EventoAuditoriaVista, 'actorTipo' | 'actorNombre'> & Partial<Pick<EventoAuditoriaVista, 'actorCorreo' | 'actorOrigen'>>,
): string {
  if (evento.actorTipo === 'ia') return 'La IA';
  if (evento.actorTipo === 'sistema') return 'El sistema';
  if (evento.actorOrigen === 'chatwoot') return `Chatwoot: ${evento.actorNombre ?? 'sin nombre'}`;
  const nombre = evento.actorNombre ?? evento.actorCorreo ?? null;
  if (!nombre) return 'Persona eliminada';
  return evento.actorCorreo && evento.actorNombre ? `${evento.actorNombre} · ${evento.actorCorreo}` : nombre;
}

/** Cada tipo de registro en palabras del negocio (el filtro y la columna «Sobre qué»). */
const ETIQUETA_RECURSO: Readonly<Record<string, string>> = {
  cliente: 'Cliente',
  lead: 'Lead',
  cita: 'Cita',
  pago: 'Pago',
  orden: 'Orden',
  usuario: 'Persona del equipo',
  cuenta: 'Negocio',
  campana: 'Campaña',
  segmento_campana: 'Segmento de campaña',
  plantilla_whatsapp: 'Plantilla de WhatsApp',
  servicio: 'Servicio',
  precio_servicio: 'Precio de un servicio',
  promocion: 'Promoción',
  profesional: 'Profesional',
  bloqueo_profesional: 'Bloqueo de agenda',
  confirmacion_profesional: 'Confirmación del profesional',
  documental_documento: 'Documento',
  documental_vencimiento: 'Vencimiento de un documento',
  documental_matriz: 'Quién ve cada categoría de documentos',
  documental_accesos: 'Registro de accesos a documentos',
  documental_envio_ajustes: 'Envío de documentos por chat',
  sesion: 'Sesión',
  auditoria: 'Auditoría',
  agente: 'La IA',
  ia: 'Inteligencia artificial',
  agenda_ia_reserva: 'Cita apartada por la IA',
  agenda_ia_regla_servicio: 'Regla de agenda de la IA',
  linea_whatsapp: 'Línea de WhatsApp',
  numero_whatsapp_oficial: 'Número de WhatsApp',
  numero_whatsapp_qr: 'Número de WhatsApp (QR)',
  conexion_meta: 'Conexión con Meta',
  conector: 'Conexión',
  claves_api: 'Claves de servicios',
  etiqueta_chatwoot: 'Etiqueta de Chatwoot',
  conversacion_chatwoot: 'Conversación de Chatwoot',
  tarea_protocolo: 'Tarea de seguimiento',
  tarea_contacto: 'Tarea',
  protocolo: 'Protocolo de seguimiento',
  instancia_protocolo: 'Seguimiento de un cliente',
  llamada: 'Llamada',
  solicitud_datos: 'Solicitud de datos personales',
  carga_clientes: 'Carga de clientes',
  carga_base: 'Carga de una base a Chatwoot',
  pipeline: 'Pipeline',
  scoring: 'Prioridad de los leads',
  ajuste_cuenta: 'Ajustes del negocio',
  politica_mfa: 'Código de seguridad',
  permiso: 'Permisos',
  respuestas_rapidas: 'Respuestas rápidas',
  lista_espera: 'Lista de espera',
  disparador: 'Regla automática',
  automatizacion: 'Automatización',
  saldos_umbrales: 'Aviso de saldo',
  inventario_producto: 'Producto de inventario',
  inventario_bodega: 'Bodega',
  inventario_movimiento: 'Movimiento de inventario',
  inventario_arqueo: 'Conteo de inventario',
  inventario_configuracion: 'Ajustes de inventario',
  agenda: 'Agenda',
  alertas_turno: 'Alertas al turno',
  alertas_turno_franja: 'Franja de alertas al turno',
  baja_campanas: 'Baja de campañas',
  presupuesto_campanas: 'Presupuesto de campañas',
  etiqueta_regla: 'Regla por etiqueta',
  etiquetas_temperatura: 'Etiquetas de temperatura',
  material_agente: 'Material para enviar',
  servicio_ficha_agente: 'Ficha de un servicio para la IA',
  negocio_tema_agente: 'Conocimiento del negocio',
  agente_si_preguntan: 'Respuesta de la IA',
  redes_sociales: 'Redes sociales',
  redes_regla: 'Regla de redes sociales',
  reporte_agendadas_envio: 'Reporte de agendadas',
  indicadores_contrato_ajustes: 'Ajustes de los indicadores',
  aviso_marketing: 'Aviso de marketing',
  autorizacion_comercial: 'Autorización comercial',
  beneficiario: 'Beneficiario',
  demostracion: 'Demostración',
  disponibilidad_incidente: 'Disponibilidad',
  documental_categoria: 'Categoría de documentos',
  exclusion_ya_gestionado: 'Marca «ya gestionada»',
  exclusion_exportaciones: 'Lista de ya gestionadas',
  bienvenida_anuncio: 'Anuncio de bienvenida',
  bandeja_asesoras: 'Bandeja de asesoras',
  interruptor: 'Interruptor',
  google_ads_envio: 'Envío a Google Ads',
};

/** El tipo de registro en palabras («documental_documento» → «Documento»); uno desconocido, sin guiones bajos. */
export function etiquetaRecurso(recurso: string): string {
  const conocida = ETIQUETA_RECURSO[recurso];
  if (conocida) return conocida;
  const texto = recurso.replace(/_/g, ' ');
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** «Sobre qué», en palabras: el tipo y, si quien mira puede verlo, su nombre («Cliente: Ana Pérez»). Nunca un id. */
export function sobreQue(evento: Pick<EventoAuditoriaVista, 'recurso'> & Partial<Pick<EventoAuditoriaVista, 'sobre'>>): string {
  const tipo = etiquetaRecurso(evento.recurso);
  return evento.sobre ? `${tipo}: ${evento.sobre}` : tipo;
}

/**
 * Un dato interno que no se enseña en el detalle: identificadores, huellas y valores cifrados (`telefonoHash`,
 * `clienteId`, `v1.…`). No le dicen nada a quien audita y parecen un error.
 */
export function esDatoInterno(clave: string, valor: unknown): boolean {
  if (/(Id|_id|Hash|_hash|Cifrado|_cifrado|Ref|_ref|sha256)$/.test(clave) || clave === 'id') return true;
  if (typeof valor !== 'string') return false;
  return /^v1\.[A-Za-z0-9_-]+\./.test(valor) || /^[0-9a-f]{40,}$/i.test(valor) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(valor);
}

/** Lo que pasa la búsqueda y el recurso. Un filtro vacío no filtra. */
export function filtrarEventos(
  items: readonly EventoAuditoriaVista[],
  filtro: FiltroAuditoria,
  etiquetaAccion: (accion: string) => string = accion => accion,
): EventoAuditoriaVista[] {
  const aguja = plano(filtro.busqueda);
  return items.filter(evento => {
    if (filtro.recurso && evento.recurso !== filtro.recurso) return false;
    if (!aguja) return true;
    // El número interno no se ve, pero se puede pegar desde el CSV para encontrar su evento.
    return plano(`${quienHizo(evento)} ${evento.accion} ${etiquetaAccion(evento.accion)} ${sobreQue(evento)} ${evento.recursoId ?? ''}`).includes(aguja);
  });
}

/** Recursos presentes en lo cargado, sin repetir y en orden; el elegido no desaparece aunque ya no haya. */
export function recursosPresentes(items: readonly EventoAuditoriaVista[], elegido = ''): string[] {
  const unicos = new Set(items.map(evento => evento.recurso));
  if (elegido) unicos.add(elegido);
  return [...unicos].sort();
}

/** Nombre del CSV: lleva el rango cuando lo hay, para no confundir dos exportaciones. */
export function nombreArchivoCsv(desde: string | null, hasta: string | null, hoy: string): string {
  if (!desde && !hasta) return `auditoria-${hoy}.csv`;
  return `auditoria-${desde ?? 'inicio'}-a-${hasta ?? hoy}.csv`;
}
