/**
 * Calendario de la agenda, vistas Día y Semana (AGENDA-CALENDARIO, pedido del
 * usuario; análisis aprobado ese día).
 *
 * Contrato entre el backend (`backend/src/modulos/agenda/`, tablas de la
 * migración 067) y el panel (`frontend-crm/src/app/paginas/panel/agenda/`).
 * Las dos vistas usan la misma respuesta (`CalendarioAgenda`); solo cambia el
 * rango pedido.
 *
 * Todo instante va en ISO 8601. Las horas sueltas (`HH:MM`) son de Bogotá,
 * que no cambia de hora en el año (UTC−5).
 */
import type { EstadoCita, TipoCita } from './modelo';

//*****************************************************//
//****  Bloqueos y franjas                         ****//
//*****************************************************//

/**
 * Lo más que dura un bloqueo puntual de la agenda de un profesional (vacaciones, congreso), en días. Un bloqueo cierra
 * su agenda para el panel y para la IA; una ausencia más larga se maneja desactivando al profesional.
 */
export const DIAS_MAXIMOS_BLOQUEO_PUNTUAL = 366;

/** Cuántas franjas puede tener un día del horario de un profesional (mañana, tarde, un turno partido…). */
export const FRANJAS_POR_DIA = 6;

/** Lo que un profesional bloquea en su agenda (`bloqueos_profesional.tipo`, 067). */
export const TIPOS_BLOQUEO_PROFESIONAL = ['almuerzo', 'congreso', 'vacaciones', 'otro'] as const;
export type TipoBloqueoProfesional = (typeof TIPOS_BLOQUEO_PROFESIONAL)[number];

/**
 * Un tramo en el que no se agenda, ya convertido a instantes dentro del rango
 * pedido. Los bloqueos semanales del profesional (el almuerzo) llegan
 * expandidos: uno por cada día del rango en que aplican.
 *
 * - `origen: 'profesional'`: de `bloqueos_profesional` (067); `id` es su fila.
 * - `origen: 'negocio'`: de la cuenta (`agenda_ia_bloqueos`, 042: off, cierre,
 *   vacaciones, bloqueo o un festivo local).
 * - `origen: 'festivo'`: festivo nacional (`FESTIVOS_NACIONALES`); `id` es null
 *   porque no es una fila de la base.
 */
export interface BloqueoCalendario {
  id: string | null;
  inicio: string;
  fin: string;
  tipo: TipoBloqueoProfesional | 'festivo' | 'cierre' | 'off' | 'bloqueo';
  motivo: string | null;
  origen: 'profesional' | 'negocio' | 'festivo';
}

/** Una franja de la jornada semanal del profesional (`disponibilidad`, 001). */
export interface FranjaCalendario {
  /** 0 domingo … 6 sábado, como `disponibilidad.dia_semana`. */
  diaSemana: number;
  /** `HH:MM`, hora de Bogotá. */
  horaInicio: string;
  horaFin: string;
}

//*****************************************************//
//****  Citas, profesionales y respuesta           ****//
//*****************************************************//

export interface CitaCalendario {
  id: string;
  profesionalId: string;
  clienteId: string;
  /**
   * Nombre visible del cliente (descifrado en la API; nunca el documento ni
   * el celular). `null` si quien consulta tiene `cita:leer` pero no
   * `cliente:leer` sobre ese cliente (protección de datos): el panel pinta «Cliente».
   */
  clienteNombre: string | null;
  /**
   * Por qué no va el nombre: `otra_persona` (la cita es de otra persona del equipo y quien mira solo ve las suyas) o
   * `sin_permiso` (puede ver la cita pero no a ese cliente). Ausente si va el nombre.
   */
  sinNombre?: 'otra_persona' | 'sin_permiso';
  tipo: TipoCita;
  motivo: string | null;
  inicio: string;
  fin: string;
  estado: EstadoCita;
  /** Check-in de recepción (`citas.llegada_en`, 006). */
  llegadaEn: string | null;
  /** Cierre de la atención (`citas.atencion_cerrada_en`, 067). */
  atencionCerradaEn: string | null;
  /** Por dónde se confirmó (`citas.confirmada_via`, 006). */
  confirmadaVia: string | null;
  /** El cliente pulsó «Confirmo» en el recordatorio (054). No cambia el estado (V-6). */
  confirmoClienteEn: string | null;
  /** Se dejó dentro de un bloqueo de su profesional (`NOTA_CITA_DEJADA_EN_BLOQUEO`): recepción la revisa. */
  notaBloqueo?: string | null;
}

export interface ProfesionalCalendario {
  id: string;
  nombre: string;
  especialidades: string[];
  /** Foto de su usuario (066) o null: entonces se pintan las iniciales en `color`. */
  foto: string | null;
  /** De `colorProfesional(id)`: el mismo profesional, el mismo color siempre. */
  color: string;
  iniciales: string;
  /**
   * Cada cuánto se ofrece una hora de inicio y en qué múltiplos va la
   * duración (30 por defecto).
   */
  intervaloMinutos: number;
  franjas: FranjaCalendario[];
  bloqueos: BloqueoCalendario[];
  citas: CitaCalendario[];
}

/**
 * Lo que la IA apartó o confirmó en su propio calendario (`agenda_ia_reservas`,
 * 042). No tiene profesional ni datos del cliente: la vista Día lo pinta en
 * una franja aparte, solo de lectura (decisión del usuario).
 */
export interface ReservaIaCalendario {
  id: string;
  inicio: string;
  fin: string;
  estado: string;
}

export interface CalendarioAgenda {
  /** AAAA-MM-DD, el rango pedido (ambos incluidos). */
  desde: string;
  hasta: string;
  /**
   * Primera y última hora de la rejilla. Sale de las franjas de los
   * profesionales que se devuelven (respuesta 4.2: no hay tabla de sedes; la
   * negocio tiene una sola).
   */
  horario: { inicio: string; fin: string };
  profesionales: ProfesionalCalendario[];
  /** Cierres, festivos y bloqueos del negocio: valen para todos los profesionales. */
  bloqueosNegocio: BloqueoCalendario[];
  reservasIa: ReservaIaCalendario[];
  /** Quien consulta solo ve su propia agenda (el profesional): el panel dice «Tu agenda». Ausente: ve la de todos. */
  soloPropia?: boolean;
}

//*****************************************************//
//****  Resumen para las vistas Mes y Año          ****//
//*****************************************************//

/**
 * Rango máximo de `GET /api/agenda/resumen`: un año entero, bisiesto incluido.
 * El calendario Día/Semana sigue con su tope de 14 días; este es otro endpoint,
 * liviano, que solo cuenta.
 */
export const DIAS_MAXIMOS_RESUMEN_AGENDA = 366;

/** Un día del resumen. Sin datos de clientes: solo la fecha y números. */
export interface DiaResumenAgenda {
  /** AAAA-MM-DD, día de Bogotá. */
  fecha: string;
  /**
   * Citas de ese día con las mismas reglas que `CalendarioAgenda`: sin las que
   * no ocupan la agenda (`ESTADOS_CITA_QUE_NO_OCUPAN`) y solo de los
   * profesionales que quien pregunta puede ver. Una cita cuenta en cada día de
   * Bogotá que toca, como la pinta la vista Día.
   *
   * No cuenta las reservas de la agenda de la IA (`reservasIa` del
   * calendario): no tienen profesional, así que no se pueden repartir por las
   * columnas que se ven, y la vista Día las pinta aparte.
   */
  citas: number;
  /** Festivo nacional (`FESTIVOS_NACIONALES`, la misma lista del calendario). */
  festivo: boolean;
}

/**
 * Ocupación por día para las vistas Mes y Año (solo lectura). `dias` trae
 * todos los días de `desde` a `hasta`, también los de 0 citas, en orden.
 */
export interface ResumenAgenda {
  /** AAAA-MM-DD, el rango pedido (ambos incluidos). */
  desde: string;
  hasta: string;
  dias: DiaResumenAgenda[];
}

//*****************************************************//
//****  Estado que se ve en el calendario          ****//
//*****************************************************//

/**
 * Los estados que nombra el usuario. No se guardan: salen de `estado` más el
 * check-in (`llegadaEn`) y el cierre (`atencionCerradaEn`).
 */
export const ESTADOS_VISUALES_CITA = ['por_confirmar', 'confirmada', 'en_atencion', 'atendida', 'sin_llegar', 'no_asistio'] as const;
export type EstadoVisualCita = (typeof ESTADOS_VISUALES_CITA)[number];

/**
 * Minutos después de la hora de inicio en que una cita sin check-in pasa a
 * «sin llegar» (respuesta 4.19). Antes de eso es un retraso normal y marcarla
 * en rojo solo haría ruido.
 */
export const TOLERANCIA_SIN_LLEGAR_MIN = 10;

/**
 * Estado que se pinta para una cita.
 *
 * - `propuesta` → por confirmar; `confirmada_local` → confirmada. Las dos
 *   pasan a «sin llegar» si van más de `toleranciaMin` minutos desde el inicio
 *   y nadie registró la llegada. Se calcula, no se guarda: el reloj avanza y
 *   el estado guardado no.
 * - `asistio` → en atención mientras no se cierre la atención; atendida
 *   después. También atendida si el día de la cita (en Bogotá) ya pasó aunque
 *   nadie la haya cerrado: una atención no sigue abierta al día siguiente, y
 *   sin esto las citas de antes del calendario (o la que se olvidó cerrar)
 *   quedaban «en atención» para siempre (corrección del PR #1, con la 068).
 * - `no_asistio` → no asistió (lo marcó recepción).
 * - `cancelada` y `liberada` no se dibujan en la rejilla (respuesta 4.16) y el
 *   contrato no tiene un estado visual para ellas; si llegaran aquí se tratan
 *   como «confirmada», el bloque sin marcas, para no pintar una alarma ni una
 *   tarea que no existe.
 */
export function estadoVisualCita(
  cita: Pick<CitaCalendario, 'estado' | 'inicio' | 'llegadaEn' | 'atencionCerradaEn'>,
  ahora: Date,
  toleranciaMin: number = TOLERANCIA_SIN_LLEGAR_MIN,
): EstadoVisualCita {
  switch (cita.estado) {
    case 'no_asistio':
      return 'no_asistio';
    case 'asistio': {
      if (cita.atencionCerradaEn) return 'atendida';
      const dia = diaBogota(cita.inicio);
      return dia !== '' && dia < diaBogota(ahora) ? 'atendida' : 'en_atencion';
    }
    case 'propuesta':
    case 'confirmada_local': {
      const inicio = Date.parse(cita.inicio);
      const pasada = Number.isFinite(inicio) && ahora.getTime() - inicio > toleranciaMin * 60_000;
      if (pasada && !cita.llegadaEn) return 'sin_llegar';
      return cita.estado === 'propuesta' ? 'por_confirmar' : 'confirmada';
    }
    default:
      return 'confirmada';
  }
}

/** AAAA-MM-DD de un instante en Bogotá (UTC−5 todo el año). Vacío si el instante no es válido. */
function diaBogota(instante: string | Date): string {
  const ms = typeof instante === 'string' ? Date.parse(instante) : instante.getTime();
  return Number.isFinite(ms) ? new Date(ms - 5 * 3_600_000).toISOString().slice(0, 10) : '';
}

//*****************************************************//
//****  Color de cada profesional                 ****//
//*****************************************************//

/**
 * Paleta fija para los profesionales (respuesta 4.9: se calcula, no se
 * guarda). Tonos medios que dejan leer iniciales en blanco y no se confunden
 * con los colores de los tipos de cita ni con el naranja de la hora actual.
 */
export const PALETA_PROFESIONALES = [
  '#2C4B86',
  '#3B82C4',
  '#5D7597',
  '#B7791F',
  '#1E40AF',
  '#9A5B13',
  '#475569',
  '#6B7F99',
] as const;
export type ColorProfesional = (typeof PALETA_PROFESIONALES)[number];

/**
 * Color de un profesional, a partir de su id (hash FNV-1a de 32 bits). Es
 * determinista: el mismo id da el mismo color en cualquier pantalla y sesión,
 * sin guardar nada en la base.
 */
export function colorProfesional(id: string): ColorProfesional {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return PALETA_PROFESIONALES[hash % PALETA_PROFESIONALES.length] ?? PALETA_PROFESIONALES[0];
}

//*****************************************************//
//****  Profesionales que administra el negocio    ****//
//*****************************************************//

/**
 * (ampliación): un profesional tal como lo ve y lo administra «Agenda › Horario de los
 * profesionales». Muchos no usan el CRM: el usuario vinculado es opcional. Los servicios que hace son los de la
 * matriz de «Asignación y calificación» (su dueña; aquí se leen).
 */
export interface ProfesionalAgenda {
  id: string;
  nombre: string;
  /** El color con que se pinta: el elegido o, sin él, el calculado. */
  color: string;
  /** El que eligió el negocio (uno de `PALETA_PROFESIONALES`), o null. */
  colorElegido: string | null;
  activo: boolean;
  usuarioId: string | null;
  usuarioNombre: string | null;
  servicios: { id: string; nombre: string }[];
  /** Citas que tiene (de cualquier fecha): con citas no se borra, se desactiva. */
  citas: number;
  tieneHorario: boolean;
  /**
   * «Llenar el día desde» (`HH:MM` de Bogotá): las horas de antes solo se ofrecen cuando ese día ya no le queda ninguna
   * libre desde esa hora. `null`: el día se llena sin orden. Se cambia con el horario (`PUT profesionales/:id/jornada`).
   */
  llenarDesde: string | null;
}

export interface ProfesionalesAgenda {
  items: ProfesionalAgenda[];
  /** Quien ve la agenda entera y no es de solo lectura: agrega, edita, desactiva y borra (la API exige lo mismo). */
  puedeGestionar: boolean;
  /** Personas activas del equipo que aún no son profesionales, para vincular (vacía sin `puedeGestionar`). */
  usuariosLibres: { id: string; nombre: string }[];
}

/** Lo que se manda al agregar o editar (al editar, los campos que no vienen no cambian). */
export interface PeticionProfesionalAgenda {
  nombre?: string;
  color?: string | null;
  usuarioId?: string | null;
  activo?: boolean;
}

//*****************************************************//
//****  Validar y reprogramar                      ****//
//*****************************************************//

/** Lo que se comprueba antes de agendar o mover una cita (`POST agenda/citas/validar`). */
export interface EntradaValidacionCita {
  profesionalId: string;
  inicio: string;
  fin: string;
  /** Al reprogramar: la propia cita no cuenta como cruce. */
  citaId?: string;
}

/**
 * Por qué no cabe. Desde la la agenda
 * manual solo rechaza `cruce_cita` (el profesional ya está ocupado) y, con
 * `fuera_de_horario`, un tramo imposible (fin antes del inicio o de un día a
 * otro). `bloqueo` e `intervalo` ya no se producen: la jornada, los bloqueos
 * del profesional no impiden agendar a mano.
 */
export type MotivoValidacionCita = 'cruce_cita' | 'fuera_de_horario' | 'bloqueo' | 'intervalo';

export interface ResultadoValidacionCita {
  valida: boolean;
  motivo: MotivoValidacionCita | null;
  /** En tuteo y sin datos de clientes. Null si es válida. */
  mensaje: string | null;
  /**
   * Solo al validar sin guardar, y solo si cabe: el tramo cae fuera del horario
   * del profesional o en un bloqueo de su agenda (vacaciones, congreso,
   * almuerzo…). No impide agendar; el panel lo muestra para que quien agenda
   * lo vea antes.
   */
  aviso?: string;
}

/** Mover una cita a otra hora, y si se quiere a otro profesional. */
export interface ReprogramarCita {
  inicio: string;
  fin: string;
  profesionalId?: string;
}

//*****************************************************//
//****  Reasignación asistida al bloquear            ****//
//*****************************************************//

/**
 * Lo que se hace con una cita que cae dentro del bloqueo de su profesional (vacaciones, congreso…):
 * - `otro_profesional`: la misma hora con otro profesional que hace ese servicio y está libre;
 * - `otro_horario`: el mismo profesional (u otro), a otra hora fuera del bloqueo;
 * - `dejar`: la cita se queda; la agenda la marca «Revisar: el profesional no estará» para que recepción la gestione.
 */
export const ACCIONES_CITA_EN_BLOQUEO = ['otro_profesional', 'otro_horario', 'dejar'] as const;
export type AccionCitaEnBloqueo = (typeof ACCIONES_CITA_EN_BLOQUEO)[number];

/** El texto con el que queda marcada una cita que se deja dentro del bloqueo de su profesional. */
export const NOTA_CITA_DEJADA_EN_BLOQUEO = 'Revisar: el profesional no estará';

/**
 * Por qué se sugieren esos profesionales:
 * - `servicio`: el motivo de la cita nombra un servicio del catálogo; son los de su «Quién lo atiende», en ese orden;
 * - `comparten`: hacen alguno de los servicios del profesional ausente, en el orden de «Quién lo atiende»;
 * - `todos`: el ausente no tiene servicios asignados; van todos los profesionales activos.
 */
export type RazonAlternativasCita = 'servicio' | 'comparten' | 'todos';

/**
 * Si se le puede escribir al cliente con la plantilla aprobada de la confirmación (la nueva fecha y hora). Solo en
 * citas de asesoría (la plantilla dice «cita de asesoría») y con el envío encendido. `motivo` en palabras del negocio.
 */
export interface AvisoClienteCita {
  posible: boolean;
  motivo: string | null;
}

/** Una cita del profesional que cae dentro del bloqueo, con a quién se le puede pasar a esa misma hora. */
export interface CitaAfectadaBloqueo {
  citaId: string;
  inicio: string;
  fin: string;
  tipo: TipoCita;
  motivo: string | null;
  estado: EstadoCita;
  /** Como en el calendario: `null` si quien consulta no ve al cliente. */
  clienteNombre: string | null;
  /** El servicio del catálogo que se reconoce en el motivo, si hay uno. */
  servicio: string | null;
  razonAlternativas: RazonAlternativasCita;
  /** Libres a esa hora (sin otra cita, sin un bloqueo y dentro de su horario si lo tiene), en orden. */
  alternativas: { profesionalId: string; nombre: string }[];
  /** Ya se dejó marcada antes (`NOTA_CITA_DEJADA_EN_BLOQUEO`). */
  dejada: boolean;
  avisoCliente: AvisoClienteCita;
}

/** `POST agenda/bloqueos/citas-afectadas` con el mismo cuerpo de crear un bloqueo: no guarda nada. */
export interface CitasAfectadasBloqueo {
  total: number;
  citas: CitaAfectadaBloqueo[];
}

/** `POST agenda/bloqueos/citas/:citaId`: qué hacer con una cita que cae en un bloqueo. */
export interface DecisionCitaEnBloqueo {
  accion: AccionCitaEnBloqueo;
  /** Con `otro_profesional` (obligatorio) y con `otro_horario` (opcional: sin él, el mismo). */
  profesionalId?: string;
  /** Con `otro_horario`: instantes ISO. */
  inicio?: string;
  fin?: string;
  /** Con `otro_profesional` u `otro_horario`: escribirle al cliente la nueva fecha y hora con la plantilla aprobada. */
  avisarCliente?: boolean;
}

/** Qué pasó con el aviso al cliente: `enviado`, o por qué no salió. */
export type ResultadoAvisoCambio = 'enviado' | 'no_pedido' | 'apagado' | 'no_aplica' | 'fallido';

export interface ResultadoCitaEnBloqueo {
  citaId: string;
  accion: AccionCitaEnBloqueo;
  aviso: ResultadoAvisoCambio;
  /** En palabras del negocio, para mostrar debajo de la cita. */
  mensaje: string;
}
