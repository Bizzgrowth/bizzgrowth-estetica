/**
 * Confirmación de la cita por el profesional (
 * frente E-P2E) y avisos de agenda a recepción.
 *
 * Lo que comparten la API y el panel. La lógica vive en
 * `backend/src/modulos/agenda/casos-confirmacion-profesional.ts`; la tabla, en
 * `backend/sql/045_confirmacion_profesional.sql`.
 */

/**
 * Estado de la solicitud de confirmación al profesional (una por cita).
 *
 * - `pendiente`: se espera la respuesta; quedan avisos por mandar o están en
 *   camino. Es lo que el panel llama «esperando al profesional».
 * - `confirmada`, `rechazada`, `propone_otra`: respondió (por WhatsApp o lo
 *   registró recepción en el panel porque lo dijo por teléfono).
 * - `escalada`: tres avisos sin respuesta; lo decide supervisión. Sigue
 *   aceptando la respuesta del profesional si llega tarde.
 * - `sin_respuesta`: la cita salió de la agenda (se canceló, se liberó o ya
 *   ocurrió) sin que el profesional respondiera. Es un cierre.
 */
export const ESTADOS_CONFIRMACION_PROFESIONAL = [
  'pendiente',
  'confirmada',
  'rechazada',
  'propone_otra',
  'sin_respuesta',
  'escalada',
] as const;
export type EstadoConfirmacionProfesional = (typeof ESTADOS_CONFIRMACION_PROFESIONAL)[number];

/** Estados en los que el panel la muestra como «esperando profesional». */
export const ESTADOS_ESPERANDO_PROFESIONAL: readonly EstadoConfirmacionProfesional[] = ['pendiente', 'escalada'];

/** Lo que el profesional puede responder: los tres botones de la plantilla. */
export const RESPUESTAS_PROFESIONAL = ['confirmar', 'rechazar', 'proponer_otra'] as const;
export type RespuestaProfesional = (typeof RESPUESTAS_PROFESIONAL)[number];

/**
 * Por dónde llegó la respuesta: `whatsapp` (botón de la plantilla, ruta
 * interna) o `panel` (recepción registra lo que el profesional dijo por
 * teléfono).
 */
export const CANALES_RESPUESTA_PROFESIONAL = ['whatsapp', 'panel'] as const;
export type CanalRespuestaProfesional = (typeof CANALES_RESPUESTA_PROFESIONAL)[number];

/** Lo que falta para que el aviso salga por WhatsApp. El orden es el del texto del panel. */
export const FALTAS_CANAL_PROFESIONAL = ['interruptor', 'telefono', 'plantilla'] as const;
export type FaltaCanalProfesional = (typeof FALTAS_CANAL_PROFESIONAL)[number];

/** Por qué una hora propuesta no cabe en la agenda del profesional. */
export const MOTIVOS_PROPUESTA_INVALIDA = ['pasada', 'fuera_de_franja', 'cruce'] as const;
export type MotivoPropuestaInvalida = (typeof MOTIVOS_PROPUESTA_INVALIDA)[number];

/** Filtros de la lista del panel. */
export const FILTROS_CONFIRMACION_PROFESIONAL = ['esperando', 'respondidas', 'todas'] as const;
export type FiltroConfirmacionProfesional = (typeof FILTROS_CONFIRMACION_PROFESIONAL)[number];

export const NOMBRE_ESTADO_PROFESIONAL: Readonly<Record<EstadoConfirmacionProfesional, string>> = {
  pendiente: 'Esperando al profesional',
  confirmada: 'El profesional confirmó',
  rechazada: 'El profesional rechazó',
  propone_otra: 'Propone otra hora',
  sin_respuesta: 'Sin respuesta (la cita salió de la agenda)',
  escalada: 'Sin respuesta: la decide supervisión',
};

export const NOMBRE_FALTA_CANAL: Readonly<Record<FaltaCanalProfesional, string>> = {
  interruptor: 'encender el envío por WhatsApp',
  telefono: 'el teléfono del profesional',
  plantilla: 'la plantilla aprobada por Meta',
};

export const NOMBRE_MOTIVO_PROPUESTA: Readonly<Record<MotivoPropuestaInvalida, string>> = {
  pasada: 'la hora ya pasó',
  fuera_de_franja: 'fuera de la jornada del profesional',
  cruce: 'se cruza con otra cita',
};

/** «Sin aviso automático: falta el teléfono del profesional y la plantilla aprobada por Meta». */
export function textoSinCanal(faltas: readonly FaltaCanalProfesional[]): string {
  const nombres = FALTAS_CANAL_PROFESIONAL.filter(f => faltas.includes(f)).map(f => NOMBRE_FALTA_CANAL[f]);
  if (nombres.length === 0) return '';
  const lista = nombres.length === 1 ? nombres[0] : `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
  return `Sin aviso automático: falta ${lista}`;
}

export interface FranjaHoraria {
  inicio: string;
  fin: string;
}

export interface PropuestaProfesional extends FranjaHoraria {
  /** Si cabe en la agenda del profesional ahora mismo (jornada, sin cruces, futura). */
  valida: boolean;
  motivo: MotivoPropuestaInvalida | null;
}

/** Una solicitud de confirmación tal como la ve el panel. */
export interface SolicitudProfesionalVista {
  id: string;
  citaId: string;
  profesionalId: string;
  profesionalNombre: string;
  clienteNombre: string;
  citaTipo: string;
  citaEstado: string;
  citaInicio: string;
  citaFin: string;
  estado: EstadoConfirmacionProfesional;
  /** Avisos que salieron (o se intentaron y no se sabe si llegaron). */
  intentos: number;
  maxIntentos: number;
  ultimoIntentoEn: string | null;
  /**
   * Lo que falta HOY para que el aviso salga por WhatsApp (se calcula al leer).
   * Vacío: el canal está listo. Solo se muestra mientras espera.
   */
  faltasCanal: FaltaCanalProfesional[];
  propuesta: PropuestaProfesional | null;
  /** Tras un rechazo: la siguiente disponibilidad del mismo profesional. Null si no hay en 14 días. */
  sugerencia: FranjaHoraria | null;
  respondidaEn: string | null;
  respondidaPorNombre: string | null;
  canalRespuesta: CanalRespuestaProfesional | null;
  nota: string | null;
  escaladaEn: string | null;
  creadoEn: string;
}

export interface ListaSolicitudesProfesional {
  items: SolicitudProfesionalVista[];
  /** Estado del canal externo, igual para todas las filas salvo el teléfono. */
  canal: { interruptor: boolean; plantilla: boolean; espacioMinutos: number; maxIntentos: number };
}

/** Resultado de responder (botón de WhatsApp o registro en el panel). */
export interface ResultadoRespuestaProfesional {
  solicitudId: string;
  citaId: string;
  estado: EstadoConfirmacionProfesional;
  citaEstado: string;
  /** false si era una repetición de una respuesta ya aplicada (idempotencia). */
  aplicada: boolean;
  propuesta: PropuestaProfesional | null;
  sugerencia: FranjaHoraria | null;
}

/**
 * Cuerpo de `POST /api/interno/profesional/respuesta` (token de servicio).
 * La solicitud se encuentra por `solicitudId` o por `idExternoMensaje` (el id
 * del aviso que el profesional respondió). `idRespuesta` es el id del mensaje
 * de respuesta: repetirlo no cambia nada.
 */
export interface RespuestaProfesionalInterna {
  telefono: string;
  respuesta: RespuestaProfesional;
  solicitudId?: string;
  idExternoMensaje?: string;
  idRespuesta?: string;
  propuestaInicio?: string;
}

/**
 * Eventos de los avisos de agenda del panel (respuestas del profesional
 * y, desde la migración 054, los botones del cliente en el recordatorio:
 * «Necesito cambiarla» y «Confirmo» sobre una cita que ya no está en la
 * agenda). La misma lista que `avisos_agenda_evento_check` en la base.
 */
export const EVENTOS_AVISO_AGENDA = [
  'cita_creada',
  'cita_reagendada',
  'cita_cancelada',
  'cita_liberada',
  'profesional_rechazo',
  'profesional_propone_otra',
  'profesional_escalada',
  'cliente_pide_cambio',
  'confirmo_cita_no_vigente',
] as const;
export type EventoAvisoAgenda = (typeof EVENTOS_AVISO_AGENDA)[number];

export const NOMBRE_EVENTO_AVISO: Readonly<Record<EventoAvisoAgenda, string>> = {
  cita_creada: 'Cita creada',
  cita_reagendada: 'Cita reagendada',
  cita_cancelada: 'Cita cancelada',
  cita_liberada: 'Cupo liberado',
  profesional_rechazo: 'El profesional rechazó',
  profesional_propone_otra: 'El profesional propone otra hora',
  profesional_escalada: 'Profesional sin respuesta: la decide supervisión',
  cliente_pide_cambio: 'El cliente pide cambiar la cita',
  confirmo_cita_no_vigente: 'Confirmó una cita ya liberada o cancelada',
};

/**
 * Los avisos que pide el cliente desde el recordatorio: Recepción tiene que hacer algo con ella (reagendar o reponer la
 * cita). Van primero en la lista, cada uno con su acción.
 */
export const EVENTOS_AVISO_DE_LA_CLIENTE: readonly EventoAvisoAgenda[] = ['cliente_pide_cambio', 'confirmo_cita_no_vigente'];

/** La acción de cada aviso del cliente, en el panel. */
export const ACCION_AVISO_CLIENTE: Readonly<Partial<Record<EventoAvisoAgenda, string>>> = {
  cliente_pide_cambio: 'Reagendar',
  confirmo_cita_no_vigente: 'Agendar de nuevo',
};

export interface AvisoAgendaVista {
  id: string;
  citaId: string | null;
  /** El cliente de la cita (para «Agendar de nuevo»), o `null` si el aviso no tiene cita. */
  clienteId: string | null;
  evento: EventoAvisoAgenda;
  para: 'recepcion' | 'supervision';
  citaInicio: string | null;
  profesionalNombre: string | null;
  detalle: string | null;
  creadoEn: string;
  vistoEn: string | null;
}
