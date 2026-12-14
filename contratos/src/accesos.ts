/**
 * TRAZABILIDAD: historial de accesos y de acciones delicadas.
 *
 * Por qué: alguien entró a Chatwoot con una cuenta compartida de administrador desde la red de la
 * negocio y apagó la IA de una línea desde «IA de WhatsApp»; 338 conversaciones pasaron a las asesoras. No se pudo
 * saber quién: Chatwoot solo guarda el último inicio de sesión (lo sobrescribe) y el interruptor no dejaba registro.
 *
 * Qué se registra (sin ubicación GPS):
 *  · `accesos`: cada intento de entrar al CRM (exitoso o fallido, con el correo intentado si no hay usuario), el segundo
 *    factor, el cierre de sesión y el refresco; cada vez que se abre el panel de Chatwoot (persona verificada contra
 *    Chatwoot); y cada inicio de sesión de Chatwoot que el worker ve en su base (si está conectado, opcional).
 *  · `auditoria_contexto`: a cada evento de `auditoria` que nace de una petición de una persona se le pega la IP, el
 *    navegador, el sistema, el tipo de equipo, la marca del dispositivo y, si vino desde Chatwoot, quién era allí.
 *
 * Retención: {@link RETENCION_ACCESOS_MESES} meses; el worker borra lo más viejo cada noche. Las filas de `auditoria`
 * (qué cambió, el usuario del CRM) siguen inmutables como siempre: lo que se borra es la red y el equipo.
 */

/** Ver el historial de accesos: acción reservada dentro de «Auditoría» (Dirección, Administración y Auditoría). */
export const PERMISO_ACCESOS = 'auditoria:accesos' as const;

/** Meses que se guardan los accesos y el contexto de red de las acciones (protección de datos, finalidad y circulación restringida). */
export const RETENCION_ACCESOS_MESES = 12;

/** Cabecera con la marca del dispositivo (aleatoria, la guarda el navegador; no es una huella). */
export const CABECERA_DISPOSITIVO = 'X-Dispositivo';

/** De dónde viene el acceso. */
export type OrigenAcceso = 'crm' | 'chatwoot';

/**
 * Qué pasó:
 *  · `inicio_sesion`   entró (en el CRM: contraseña y, si lo tiene, segundo factor; en Chatwoot: visto en su base);
 *  · `inicio_fallido`  no entró (`resultado` dice por qué);
 *  · `segundo_factor`  contraseña correcta, falta el código (aún no hay sesión);
 *  · `cierre_sesion`   salió;
 *  · `refresco`        la sesión se renovó sola (cada 15 min con el panel abierto);
 *  · `panel_abierto`   abrió el panel de Chatwoot con su sesión (lo manda el script inyectado, verificado por el CRM).
 */
export const EVENTOS_ACCESO = ['inicio_sesion', 'inicio_fallido', 'segundo_factor', 'cierre_sesion', 'refresco', 'panel_abierto'] as const;
export type EventoAcceso = (typeof EVENTOS_ACCESO)[number];

/** Tipo de equipo, leído del navegador (user-agent). */
export type TipoEquipo = 'computador' | 'celular' | 'tableta' | 'desconocido';

/**
 * Acciones delicadas: las que la pestaña «Accesos» enseña como «Acción». Todas escriben en `auditoria`; las que nacen
 * de una persona llevan su contexto (IP, equipo, dispositivo). La lista es de lectura: no cambia qué se audita.
 */
export const ACCIONES_DELICADAS: readonly string[] = [
  // IA desde Chatwoot
  'ia_linea_apagada',
  'ia_linea_encendida',
  'ia_linea_denegada',
  'ia_linea_fallida',
  'ia_chat_apagada',
  'ia_chat_encendida',
  'ia_continua_desde_chatwoot',
  // Apagado de emergencia del agente
  'kill_switch_activado',
  'kill_switch_simulacro',
  'kill_switch_reanudado',
  // Módulo «Inteligencia artificial» y agente
  'ia_seccion_editada',
  'ia_elemento_guardado',
  'ia_elemento_borrado',
  'ia_lista_reordenada',
  'ia_publicada',
  'ia_borrador_descartado',
  'ia_version_restaurada',
  'agente_configurado',
  // Borrados
  'lead_eliminado',
  'cliente_eliminado',
  'cliente_anonimizado',
  'cliente_anonimizado_chatwoot',
  'cita_eliminada',
  'servicio_eliminado',
  'pipeline_eliminado',
  'pipeline_etapa_borrada',
  'pipeline_accion_borrada',
  'etiqueta_regla_borrada',
  'etiqueta_eliminada',
  'numero_qr_quitado',
  // Usuarios y roles
  'usuario_creado',
  'usuario_actualizado',
  'usuario_eliminado',
  'roles_asignados',
  'restablecimiento_generado',
  'mfa_activado',
  'mfa_desactivado',
  // la verificación en dos pasos
  'mfa_restablecido',
  'mfa_codigos_regenerados',
  'mfa_equipos_olvidados',
  // qué roles deben tener el código de seguridad y desde qué día
  'politica_mfa_cambiada',
  // Envío a Meta
  'meta_capi_panel',
  // Promociones
  'promocion_creada',
  'promocion_editada',
  'promocion_encendida',
  'promocion_apagada',
];

/** Quién: una persona del CRM, una de Chatwoot o nadie conocido (un intento con un correo que no existe). */
export interface PersonaAcceso {
  tipo: 'crm' | 'chatwoot' | 'desconocida';
  /** El id del usuario del CRM (uuid) o el de Chatwoot (número, como texto). */
  id: string | null;
  nombre: string | null;
  /** Solo CRM: el correo de la cuenta o, en un intento fallido, el correo que se escribió. */
  correo: string | null;
}

/** El equipo desde el que se hizo. */
export interface EquipoAcceso {
  ip: string | null;
  navegador: string | null;
  sistema: string | null;
  equipo: TipoEquipo;
  /** La marca aleatoria del navegador (los 8 primeros caracteres bastan para comparar a simple vista). */
  dispositivo: string | null;
}

/** Una fila de la pestaña «Accesos»: un acceso o una acción delicada. */
export interface RegistroAccesoVista {
  id: string;
  tipo: 'acceso' | 'accion';
  origen: OrigenAcceso;
  /** `EventoAcceso` en un acceso; el código de la acción (`ia_linea_apagada`…) en una acción. */
  evento: string;
  /** En un acceso fallido, el motivo; en uno de Chatwoot visto en su base, `visto_en_base`. */
  resultado: string | null;
  persona: PersonaAcceso;
  equipo: EquipoAcceso;
  /** Qué cambió (acciones) o el detalle del acceso; sin datos de clientes. */
  detalle: Record<string, unknown> | null;
  ocurridoEn: string;
}

export interface ListaAccesosVista {
  items: RegistroAccesoVista[];
  /** Lo que devuelve el servidor como mucho; por encima hay que acotar. */
  tope: number;
}

/** Filtros de `GET /api/accesos` (todos opcionales). */
export interface FiltroAccesos {
  /** Días de Bogotá, AAAA-MM-DD, ambos incluidos. */
  desde?: string;
  hasta?: string;
  /** `acceso`, `accion` o vacío (los dos). Los refrescos solo salen con `evento=refresco`. */
  tipo?: 'acceso' | 'accion' | '';
  /** Texto: nombre, correo o id de la persona (CRM o Chatwoot). */
  persona?: string;
  /** IP exacta o su comienzo (`190.85.`). */
  ip?: string;
  /** Un evento o acción concreto. */
  evento?: string;
  origen?: OrigenAcceso | '';
}

/** Tope de filas por consulta. */
export const TOPE_ACCESOS = 300;
