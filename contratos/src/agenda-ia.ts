/**
 * Calendario propio de la IA en el CRM.
 *
 * Pedido del jefe de Marketing del negocio, en
 * `contexto-negocio/Correcciones_Agente_IA_Negocio_Ejemplo.pdf`  y en
 * las pruebas 4–7, 10 y 13 de la : la IA no inventa disponibilidad; consulta
 * un calendario propio, administrable desde el panel, con horario base por
 * día, días off, festivos y cierres, bloqueo de un día o de una franja con un
 * clic, cupo por franja (inicial 4), margen mínimo de 2 h y zona
 * la zona horaria del negocio. **La asesora confirma**, o la IA misma con el
 * horario y los datos completos (`confirmar`).
 *
 * Este archivo es el contrato entre tres partes, para que compilen contra la
 * misma definición:
 * - el backend (`backend/src/modulos/agenda-ia/`, tablas en
 *   `backend/sql/042_agenda_ia.sql`);
 * - el agente de IA, que llama a `/api/interno/agente/agenda-ia/*` con su
 *   token de servicio (`RUTAS_AGENTE_AGENDA_IA`);
 * - el panel (`frontend-crm/src/app/paginas/panel/agenda-ia/`).
 *
 * Minimización: nada de lo que recibe el agente lleva datos de una persona:
 * instantes, cupos, motivos e ids de reserva.
 *
 * Interruptor: `agenda_ia_ajustes.activo`, apagado por defecto, se enciende
 * desde el panel. Apagado, toda la API del agente responde `agenda_apagada` y
 * la asesora agenda como hoy.
 *
 * Festivos: los nacionales salen de `FESTIVOS_NACIONALES`
 * (`backend/src/modulos/protocolos/motor-protocolos.ts`), la única lista de
 * festivos del CRM; después del último que conoce, la IA no ofrece nada. Los
 * bloqueos de tipo `festivo` son solo los extra o locales que marque el negocio.
 *
 * Caducidad (, 048): una reserva `apartada` que nadie
 * confirma en `caducidadHoras` (por cuenta; 24 h propuestas [PENDIENTE
 * CLIENTE]) la libera un trabajo programado del CRM, con motivo `caducada` y
 * auditada, y su cupo vuelve a ofrecerse. No toca las confirmadas ni las
 * escaladas.
 */

import { ZONA_HORARIA } from './zona';
import type { ReglaServicioParaAgente } from './agenda-ia-reglas';

/** Toda la lógica de la agenda opera en esta zona (Andrés ). */
export const ZONA_AGENDA_IA = ZONA_HORARIA;

/**
 * Formato de los instantes que devuelve la API: ISO 8601 con segundos y el
 * desfase de Bogotá, que no tiene horario de verano. Ejemplo:
 * `T19:00:00-05:00`.
 */
export const FORMATO_INSTANTE_AGENDA_IA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-05:00$/;

/** Formato aceptado en las peticiones: ISO 8601 con zona explícita (`Z` o `±HH:MM`). Sin zona es ambiguo y se rechaza. */
export const FORMATO_ENTRADA_INSTANTE_AGENDA_IA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Permisos del panel. Los códigos están también en `permisos.ts`; la matriz por rol de negocio, en la 042. */
export const PERMISO_AGENDA_IA = {
  /** Ver la agenda de la IA, sus reservas y el historial; con `cita:transicionar`, confirmar, rechazar o liberar una reserva. */
  ver: 'agenda-ia:ver',
  /** Cambiar las reglas: interruptor, cupo, margen, franja, horizonte, horario base y bloqueos. */
  administrar: 'agenda-ia:administrar',
} as const;

//************************************************//
//****  Motivos, estados y tipos               ****//
//************************************************//

/**
 * Por qué una franja no se puede ofrecer o apartar. Se evalúan en este orden,
 * que sigue a Andrés  («validar día activo → validar horario → validar
 * cupo → validar inicio ≥ ahora + 2 h»):
 * `agenda_apagada`, `pasado`, `fuera_de_horizonte`, el día (`festivo`,
 * `cierre`, `dia_off`, `bloqueado`), `fuera_de_horario` (fuera de la ventana
 * del día), `bloqueado` (la franja), `lleno`, `menos_de_margen` y, por último,
 * `fuera_de_horario` si la hora no coincide con el inicio de una franja.
 *
 * Con `menos_de_margen` el agente **no** rechaza: escala a una persona
 * (Andrés  «Excepción < 2 horas»; prueba 4).
 */
export const MOTIVOS_AGENDA_IA = [
  'agenda_apagada',
  'pasado',
  'menos_de_margen',
  'fuera_de_horario',
  'dia_off',
  'festivo',
  'cierre',
  'bloqueado',
  'lleno',
  'fuera_de_horizonte',
] as const;
export type MotivoAgendaIa = (typeof MOTIVOS_AGENDA_IA)[number];

/** Explicación interna de cada motivo (panel y equipo). No es un texto para el cliente. */
export const EXPLICACION_MOTIVO_AGENDA_IA: Readonly<Record<MotivoAgendaIa, string>> = {
  agenda_apagada: 'La agenda de la IA está apagada: la asesora agenda.',
  pasado: 'La hora ya pasó.',
  menos_de_margen: 'Es demasiado pronto para que la IA la agende: la decide una persona.',
  fuera_de_horario: 'Fuera del horario de atención, o no es una hora de inicio de cita.',
  dia_off: 'Día sin atención.',
  festivo: 'Festivo.',
  cierre: 'Cierre extraordinario o vacaciones.',
  bloqueado: 'Bloqueado por el equipo.',
  lleno: 'No quedan cupos a esa hora.',
  fuera_de_horizonte: 'Demasiado lejos: la IA solo ofrece los días hacia adelante que fija el negocio.',
};

/** El motivo que exige escalar a una persona en vez de ofrecer alternativas. */
export const MOTIVO_ESCALAR_AGENDA_IA: MotivoAgendaIa = 'menos_de_margen';

/**
 * Estados de una reserva de la IA.
 * - `apartada`: la IA apartó el cupo; espera a que la asesora confirme. Si
 *   nadie la confirma en `caducidadHoras`, caduca y pasa a `liberada`.
 * `confirmada`: la asesora la confirmó o, la IA con los datos
 *   completos (`decididaPor` = «Agente de IA»).
 * - `rechazada`: la asesora la rechazó.
 * - `liberada`: se soltó el cupo (la asesora, el agente o la caducidad: `MotivoLiberacionAgendaIa`).
 * - `escalada`: el cliente pidió una hora antes del margen; la decide una persona.
 */
export const ESTADOS_RESERVA_AGENDA_IA = ['apartada', 'confirmada', 'rechazada', 'liberada', 'escalada'] as const;
export type EstadoReservaAgendaIa = (typeof ESTADOS_RESERVA_AGENDA_IA)[number];

/** Las que ocupan cupo. Además ocupan las citas del CRM que no están en `ESTADOS_CITA_QUE_NO_OCUPAN`. */
export const ESTADOS_RESERVA_QUE_OCUPAN: readonly EstadoReservaAgendaIa[] = ['apartada', 'confirmada'];

export const NOMBRE_ESTADO_RESERVA_AGENDA_IA: Readonly<Record<EstadoReservaAgendaIa, string>> = {
  apartada: 'Apartada por la IA',
  confirmada: 'Confirmada',
  rechazada: 'Rechazada',
  liberada: 'Liberada',
  escalada: 'Escalada a una persona',
};

/**
 * Por qué se soltó el cupo de una reserva `liberada` (048). Los dos primeros
 * son el `origen` que ya guarda la auditoría; `caducada` la libera el trabajo
 * de caducidad del CRM. Una liberada antes de la 048 no tiene motivo (`null`).
 * `cancelada` y `reagendada`: una cita YA CONFIRMADA que la
 * cliente canceló por el chat, o que cambió por otra hora (la nueva reserva
 * apunta a esta con `reagendaDe`).
 */
export const MOTIVOS_LIBERACION_AGENDA_IA = ['agente', 'panel', 'caducada', 'cancelada', 'reagendada'] as const;
export type MotivoLiberacionAgendaIa = (typeof MOTIVOS_LIBERACION_AGENDA_IA)[number];

export const NOMBRE_MOTIVO_LIBERACION_AGENDA_IA: Readonly<Record<MotivoLiberacionAgendaIa, string>> = {
  agente: 'La liberó la IA',
  panel: 'La liberó una persona',
  caducada: 'Caducó sin confirmar',
  cancelada: 'El cliente la canceló en la conversación',
  reagendada: 'El cliente la cambió a otra hora en la conversación',
};

/** Tipos de bloqueo. Sin `desde`/`hasta` es el día completo. */
export const TIPOS_BLOQUEO_AGENDA_IA = ['off', 'festivo', 'cierre', 'vacaciones', 'bloqueo'] as const;
export type TipoBloqueoAgendaIa = (typeof TIPOS_BLOQUEO_AGENDA_IA)[number];

export const NOMBRE_TIPO_BLOQUEO_AGENDA_IA: Readonly<Record<TipoBloqueoAgendaIa, string>> = {
  off: 'Día sin atención',
  festivo: 'Festivo',
  cierre: 'Cierre extraordinario',
  vacaciones: 'Vacaciones',
  bloqueo: 'Bloqueo',
};

/** Qué motivo da cada tipo de bloqueo. Las vacaciones del negocio son un cierre. */
export const MOTIVO_DE_BLOQUEO_AGENDA_IA: Readonly<Record<TipoBloqueoAgendaIa, MotivoAgendaIa>> = {
  off: 'dia_off',
  festivo: 'festivo',
  cierre: 'cierre',
  vacaciones: 'cierre',
  bloqueo: 'bloqueado',
};

/** Límites que también exige la base (042). */
export const LIMITES_AGENDA_IA = {
  capacidad: { min: 1, max: 50, defecto: 4 },
  franjaMin: { min: 15, max: 240, paso: 5, defecto: 60 },
  margenMin: { min: 0, max: 1440, defecto: 120 },
  /** el negocio pidió no ofrecer más de dos meses: 60 por defecto (105). */
  horizonteDias: { min: 1, max: 90, defecto: 60 },
  /**
   * Horas que una reserva `apartada` espera a que la confirmen antes de
   * caducar (048). 24 es el valor propuesto [PENDIENTE CLIENTE]; hasta una
   * semana: más allá ya no es apartar, es agendar sin confirmar.
   */
  caducidadHoras: { min: 1, max: 168, defecto: 24 },
  /**
   * Horas que una cita del CRM puede quedarse `propuesta` sin confirmar antes de que el CRM suelte el cupo (182). Hasta
   * dos semanas.
   */
  horasLiberarCitas: { min: 1, max: 336, defecto: 48 },
  /** 192: la regla del abono: a partir de cuántos días de anticipación se pide, y el valor (pesos o porcentaje). */
  abonoDias: { min: 1, max: 90, defecto: 2 },
  abonoMonto: { min: 1_000, max: 5_000_000 },
  abonoPorcentaje: { min: 1, max: 100 },
  /** Días que el agente puede pedir de una vez en `franjas`. */
  diasConsulta: { min: 1, max: 31, defecto: 7 },
  /** Días que el panel puede pedir de una vez en `calendario` (seis semanas). */
  diasCalendario: { min: 1, max: 42, defecto: 7 },
  alternativas: 3,
  largoServicio: 120,
  idempotencia: { min: 8, max: 100 },
  largoMotivoBloqueo: 200,
  largoNota: 300,
} as const;

/** Valores con los que nace la agenda de una cuenta: apagada, 4 por franja, franjas de 60 min, 2 h de margen, 60 días y 24 h de caducidad. */
export const AJUSTES_INICIALES_AGENDA_IA = {
  activo: false,
  capacidadFranja: LIMITES_AGENDA_IA.capacidad.defecto,
  franjaMin: LIMITES_AGENDA_IA.franjaMin.defecto,
  margenMin: LIMITES_AGENDA_IA.margenMin.defecto,
  horizonteDias: LIMITES_AGENDA_IA.horizonteDias.defecto,
  caducidadHoras: LIMITES_AGENDA_IA.caducidadHoras.defecto,
  /** un profesional sin horario cargado cuenta como disponible en todo el horario del negocio (como hasta hoy). */
  profesionalSinHorarioDisponible: true,
  /** 182: las citas del CRM sin confirmar se liberan a las 48 h. */
  horasLiberarCitas: LIMITES_AGENDA_IA.horasLiberarCitas.defecto,
  /** 182: la IA aparta el cupo y una asesora confirma la cita. */
  iaConfirma: false,
  /** 192: sin la regla del abono, todo como antes. */
  abonoActivo: false,
  abonoDias: LIMITES_AGENDA_IA.abonoDias.defecto,
  abonoTipo: 'monto' as TipoAbonoAgendaIa,
  abonoValor: 0,
} as const;

/** 192: el abono se pide como un monto fijo en pesos o como un porcentaje del precio de la asesoría. */
export const TIPOS_ABONO_AGENDA_IA = ['monto', 'porcentaje'] as const;
export type TipoAbonoAgendaIa = (typeof TIPOS_ABONO_AGENDA_IA)[number];

/**
 * 192: el abono que se pide por una cita, o `null` si no se pide. Se pide cuando la regla está encendida y la cita es a
 * MÁS de `abonoDias` días de hoy (días de calendario en Bogotá: con N = 2, hoy martes, la del viernes sí y la del jueves
 * no). Con porcentaje, sobre el precio de la asesoría; sin precio cargado, no se pide (no se inventa un monto). Pura.
 */
export function abonoParaCitaAgendaIa(
  regla: { abonoActivo: boolean; abonoDias: number; abonoTipo: TipoAbonoAgendaIa; abonoValor: number },
  diasHastaLaCita: number,
  precioAsesoriaCop: number | null,
): number | null {
  if (!regla.abonoActivo || regla.abonoValor <= 0 || diasHastaLaCita <= regla.abonoDias) return null;
  if (regla.abonoTipo === 'monto') return regla.abonoValor;
  if (!precioAsesoriaCop || precioAsesoriaCop <= 0) return null;
  // Redondeado a mil pesos, como se cobra en el negocio.
  const monto = Math.round((precioAsesoriaCop * regla.abonoValor) / 100 / 1_000) * 1_000;
  return monto > 0 ? monto : null;
}

/** «$150.000», como se escribe en Colombia. Pura. */
export function pesosAgendaIa(valor: number): string {
  return `$${Math.round(valor).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

//************************************************//
//****  API del agente (token de servicio)     ****//
//************************************************//

/**
 * Rutas del agente, relativas a la base de la API interna del CRM
 * (`http://crm-api:4000/api/interno/agente`, `CRM_URL` del agente). Las
 * protege `GuardiaServicio` con `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>`.
 *
 * - `GET  agenda-ia/franjas?desde=AAAA-MM-DD&dias=N&servicio=…` → `RespuestaFranjasAgendaIa`
 * - `POST agenda-ia/validar  PeticionValidarAgendaIa`  → `RespuestaValidarAgendaIa`
 * - `POST agenda-ia/apartar  PeticionApartarAgendaIa`  → `RespuestaApartarAgendaIa`
 * - `POST agenda-ia/liberar  PeticionLiberarAgendaIa`  → `RespuestaLiberarAgendaIa`
 * `POST agenda-ia/confirmar PeticionConfirmarAgendaIa` → `RespuestaConfirmarAgendaIa`
 * `POST agenda-ia/citas PeticionCitasAgendaIa` → `RespuestaCitasAgendaIa`
 * `POST agenda-ia/cancelar PeticionCancelarAgendaIa` → `RespuestaCancelarAgendaIa`
 * `POST agenda-ia/reagendar PeticionReagendarAgendaIa` → `RespuestaReagendarAgendaIa`
 *
 * Las POST responden 200 en todo resultado de negocio. Un cuerpo inválido da
 * 422 (`validacion`); un token ausente o distinto, 401.
 */
export const RUTAS_AGENTE_AGENDA_IA = {
  franjas: 'agenda-ia/franjas',
  validar: 'agenda-ia/validar',
  apartar: 'agenda-ia/apartar',
  liberar: 'agenda-ia/liberar',
  confirmar: 'agenda-ia/confirmar',
  citas: 'agenda-ia/citas',
  cancelar: 'agenda-ia/cancelar',
  reagendar: 'agenda-ia/reagendar',
} as const;

/** Una franja que la IA puede ofrecer: válida y con cupo en el momento de la consulta. */
export interface FranjaAgendaIa {
  /** `FORMATO_INSTANTE_AGENDA_IA`, p. ej. `T09:00:00-05:00`. */
  inicio: string;
  fin: string;
  /** Cupos libres (capacidad − ocupación), siempre ≥ 1. */
  cupoLibre: number;
}

/**
 * Consulta de franjas. `desde` por defecto es hoy en Bogotá (si es anterior,
 * se toma hoy); `dias` entre 1 y 31 (7 por defecto), recortado al horizonte.
 * `servicio` (opcional, hasta 120 caracteres): no cambia el resultado.
 */
export interface ConsultaFranjasAgendaIa {
  desde?: string;
  dias?: number;
  servicio?: string;
}

export interface RespuestaFranjasAgendaIa {
  activa: boolean;
  zona: typeof ZONA_AGENDA_IA;
  /** `agenda_apagada` cuando `activa` es `false`; si no, `null`. */
  motivo: 'agenda_apagada' | null;
  /** En orden cronológico. Vacía si la agenda está apagada o no hay cupo. */
  franjas: FranjaAgendaIa[];
  /**
   * solo si el servicio pedido tiene regla propia en «Reglas de la agenda de la IA › Por servicio»
   * (días, horas, duración o profesionales), en una frase llana. Sin regla, la clave no va y la respuesta es la de siempre.
   */
  reglaServicio?: ReglaServicioParaAgente;
  /**
   * solo cuando el servicio no tiene ningún cupo PORQUE ninguno de sus profesionales tiene horario cargado y la
   * negocio apagó «contarlo como disponible» (y la regla del servicio pide «solo cuando atiende alguno de sus
   * profesionales»). El agente no inventa horarios: deja una nota interna y asigna la conversación, sin decírselo al cliente.
   */
  sinHorarioProfesionales?: { servicio: string; profesionales: string[] };
}

/**
 * el aviso de «Reglas de la agenda de la IA» cuando «contar como disponible a un profesional sin horario» está
 * apagado (o para mostrar qué pasaría si se apaga): los profesionales que hacen algún servicio y no tienen horario
 * cargado en «Agenda», y los servicios que se quedarían sin cupos por eso (los que piden «solo cuando atiende alguno
 * de sus profesionales» y no tienen ninguno con horario). `GET /api/agenda-ia/profesionales-sin-horario` (ver).
 */
export interface AvisoProfesionalesSinHorarioAgendaIa {
  /** El valor guardado de la opción. */
  profesionalSinHorarioDisponible: boolean;
  profesionales: { id: string; nombre: string }[];
  servicios: { id: string; nombre: string }[];
}

/** `inicio` con zona explícita (`FORMATO_ENTRADA_INSTANTE_AGENDA_IA`). */
export interface PeticionValidarAgendaIa {
  inicio: string;
  /** (opcional): con él, se aplican las reglas del servicio (días, horas, duración y profesionales). */
  servicio?: string;
}

export interface RespuestaValidarAgendaIa {
  valida: boolean;
  /** `null` si es válida. */
  motivo: MotivoAgendaIa | null;
  /** Hasta 3 franjas válidas: las siguientes a la pedida; si no hay, las primeras del horizonte. Vacía si es válida o la agenda está apagada. */
  alternativas: FranjaAgendaIa[];
  /** `true` solo con `menos_de_margen`: el agente no autoagenda, escala a una persona con la hora pedida. */
  escalarAPersona: boolean;
}

/**
 * Apartar un cupo. Idempotente por `idempotencia`: repetir la misma petición
 * devuelve el mismo resultado y no aparta dos veces; la misma clave con otra
 * hora u otra conversación da 409.
 */
export interface PeticionApartarAgendaIa {
  inicio: string;
  /** Id de la conversación en Chatwoot (display_id), solo dígitos, como en `PeticionContextoAgente`. */
  conversacionId: string;
  /**
   * El servicio de interés (hasta 120 caracteres). OBLIGATORIO desde: el nombre
   * de un servicio ACTIVO del catálogo de la cuenta (el de `catalogo/buscar`), comparado sin tildes ni mayúsculas;
   * «Asesoría» sola no cuenta. Sin él, o fuera del catálogo: 422 con `detalles[0].campo = 'servicioInteres'`. La
   * reserva guarda el nombre del catálogo. También se acepta como `servicioInteres`. El tipo sigue opcional para no
   * romper a quien compila contra él; el CRM lo exige.
   */
  servicio?: string | null;
  /** Entre 8 y 100 caracteres de `[A-Za-z0-9:_.-]`, p. ej. `cw-412-msg-9981`. */
  idempotencia: string;
  /** El lead o el cliente del contexto, si se conoce (`ContextoAgente.persona`). */
  leadId?: string | null;
  clienteId?: string | null;
  /**
   * MODULO-IA : si la cita es para otra persona (su mamá, su hija…), el id de su beneficiario
   * (`POST /api/interno/agente/beneficiarios`), que debe ser de esta misma conversación. La reserva queda a su nombre;
   * `leadId`/`clienteId` siguen siendo los de quien escribe.
   */
  beneficiarioId?: string | null;
}

export type RespuestaApartarAgendaIa =
  | {
      ok: true;
      reservaId: string;
      inicio: string;
      fin: string;
      /** `apartada` al apartar; al repetir la petición, el estado actual de la reserva. */
      estado: EstadoReservaAgendaIa;
      /**
       * 192: solo si la regla del abono aplica a esta cita. La IA pide el abono con el mensaje fijo «Pedir el abono»; la
       * reserva queda por confirmar hasta que una persona valide el pago en Pagos.
       */
      abono?: { montoCop: number; dias: number };
    }
  | {
      ok: false;
      motivo: MotivoAgendaIa;
      alternativas: FranjaAgendaIa[];
      escalarAPersona: boolean;
      /** Con `menos_de_margen` queda una reserva `escalada` para que la asesora la vea; si no, `null`. */
      reservaId: string | null;
    };

/** Soltar un cupo que la IA apartó (el cliente desistió antes de que la asesora confirmara). */
export interface PeticionLiberarAgendaIa {
  reservaId: string;
}

export interface RespuestaLiberarAgendaIa {
  /** `true` si la reserva quedó liberada (también si ya lo estaba). Una confirmada, rechazada o escalada no la libera el agente. */
  ok: boolean;
  estado: EstadoReservaAgendaIa;
}

/**
 * «IA deja la cita agendada». Con el horario apartado y
 * los datos completos, el agente confirma la reserva él mismo.
 *
 * Partes del perfil que el cliente dio, **nunca sus valores** (minimización):
 * - `nombre`: nombres y primer apellido;
 * - `documento`: tipo y número de documento;
 * - `fecha` y `correo`: la fecha de nacimiento y el correo no se piden; si los
 *   da, cuentan.
 */
export const PARTES_PERFIL_AGENDA_IA = ['nombre', 'documento', 'fecha', 'correo'] as const;
export type ParteDelPerfilAgendaIa = (typeof PARTES_PERFIL_AGENDA_IA)[number];

/** Las que exige confirmar: sin cualquiera de ellas, `datos_incompletos` con lo que `faltan`. */
export const PARTES_REQUERIDAS_AGENDA_IA: readonly ParteDelPerfilAgendaIa[] = ['nombre', 'documento'];

/** Las partes requeridas que no están en `perfil`, en el orden de `PARTES_REQUERIDAS_AGENDA_IA`. Puro. */
export function partesFaltantesAgendaIa(perfil: readonly string[]): ParteDelPerfilAgendaIa[] {
  return PARTES_REQUERIDAS_AGENDA_IA.filter(parte => !perfil.includes(parte));
}

/**
 * Confirmar una reserva que la IA apartó. Idempotente por `reservaId`: si ya
 * está confirmada para la misma conversación, responde `ok: true` otra vez sin
 * volver a auditar ni a disparar nada. Desde, una reserva
 * apartada sin un servicio activo del catálogo (o con «Asesoría» sola)
 * no se confirma: 422 con `detalles[0].campo = 'servicioInteres'`.
 */
export interface PeticionConfirmarAgendaIa {
  /** El `reservaId` que devolvió `apartar` (uuid). */
  reservaId: string;
  /** Id de la conversación en Chatwoot (display_id), solo dígitos: la misma con la que se apartó. */
  conversacionId: string;
  /** Las partes del perfil que dio el cliente, sin repetir y sin sus valores. */
  perfil: ParteDelPerfilAgendaIa[];
}

/** Edad mínima para que la IA agende (un menor nunca llega a confirmar). */
export const EDAD_MINIMA_AGENDA_IA = 18;

/**
 * Etiquetas de Chatwoot de la agenda. Las pone el agente; el CRM las lee (embudo,
 * pipeline automático, vigilancia de traspasos, scoring) y `ops/compose/prod/configurar-chatwoot.sh` las crea.
 * - `agendando` (`ia-agendando`): la IA está agendando; sin aviso a las asesoras.
 * - `agendada` (`agendar-asesoria`): SOLO con la cita confirmada y los datos completos.
 * - `asesora` (`agenda-asesora`): la IA no pudo cerrar y sigue una asesora.
 */
export const ETIQUETAS_AGENDA_IA = {
  agendando: 'ia-agendando',
  agendada: 'agendar-asesoria',
  asesora: 'agenda-asesora',
} as const;

/**
 * Por qué no se confirmó, en el orden en que se evalúan (una reserva ya confirmada para la misma conversación responde
 * `ok: true` antes de mirar el interruptor: es la misma respuesta de la primera vez):
 * - `no_encontrada`: no hay una reserva con ese id;
 * - `otra_conversacion`: la reserva se apartó para otra conversación;
 * - `agenda_apagada`: el interruptor de la agenda está apagado;
 * - `no_apartada`: ya no está `apartada` (caducó, se liberó, se rechazó o es
 *   una escalada), o lo está en una hora que el panel bloqueó, cerró o sacó del
 *   horario después de apartar (`estado` sigue `apartada`; la reserva no se
 *   toca y caduca sola): `alternativas` trae la misma hora primero si sigue
 *   libre, para apartarla con una clave nueva y confirmar en el mismo turno;
 * - `pasado`: la hora ya pasó (`alternativas`, las siguientes franjas);
 * - `datos_incompletos`: faltan partes requeridas (`faltan`).
 */
export const MOTIVOS_NO_CONFIRMADA_AGENDA_IA = [
  'agenda_apagada',
  'no_encontrada',
  'otra_conversacion',
  'no_apartada',
  'pasado',
  'datos_incompletos',
  // 192: la reserva pide un abono que todavía nadie validó en Pagos. La reserva no se toca: la confirma el pago validado.
  'abono_pendiente',
] as const;
export type MotivoNoConfirmadaAgendaIa = (typeof MOTIVOS_NO_CONFIRMADA_AGENDA_IA)[number];

/** `ok: true` es la reserva confirmada. */
export type RespuestaConfirmarAgendaIa =
  | {
      ok: true;
      reservaId: string;
      inicio: string;
      fin: string;
      estado: 'confirmada';
    }
  | {
      ok: false;
      motivo: MotivoNoConfirmadaAgendaIa;
      /** El estado actual de la reserva; `null` con `no_encontrada` y `otra_conversacion` (no se informa de una reserva ajena). */
      estado: EstadoReservaAgendaIa | null;
      /** Hasta 3 franjas válidas, solo con `no_apartada`, `pasado`; vacía en los demás motivos. */
      alternativas: FranjaAgendaIa[];
      /** Solo con `datos_incompletos`: las partes requeridas que no dio; vacía en los demás motivos. */
      faltan: ParteDelPerfilAgendaIa[];
    };

//************************************************//
//****  Citas existentes: ver, cancelar, mover ****//
//************************************************//

/**
 * («la IA reconoce que la persona ya tiene cita»).
 * Las citas vigentes de quien escribe: las reservas CONFIRMADAS y futuras de la Agenda de la IA de esta conversación o
 * de la misma persona (`leadId`/`clienteId` del contexto, que el CRM cruza por el teléfono de la conversación). Nada de datos del cliente: horas, servicio y profesional.
 *
 * Qué puede hacer la IA sola (`gestionable`): cancelar o mover una reserva suya, confirmada, que empieza después del
 * margen mínimo Todo lo demás lo hace
 * una persona (`motivoNoGestionable`), y el agente la pasa con la nota.
 */
export const MOTIVOS_CITA_NO_GESTIONABLE_AGENDA_IA = [
  /** Empieza antes del margen mínimo: un cambio tan cerca lo decide una persona. */
  'dentro_del_margen',
] as const;
export type MotivoCitaNoGestionableAgendaIa = (typeof MOTIVOS_CITA_NO_GESTIONABLE_AGENDA_IA)[number];

export interface PeticionCitasAgendaIa {
  /** Id de la conversación en Chatwoot (display_id), solo dígitos. */
  conversacionId: string;
  leadId?: string | null;
  clienteId?: string | null;
}

export interface CitaVigenteAgendaIa {
  /** `reserva:<uuid>` (una reserva de la Agenda de la IA). */
  id: string;
  /** El id de la reserva, para `cancelar` y `reagendar`;  */
  reservaId: string | null;
  inicio: string;
  fin: string;
  servicio: string | null;
  /** El profesional de la cita, si se sabe (es del equipo, no del cliente). */
  profesional: string | null;
  gestionable: boolean;
  motivoNoGestionable: MotivoCitaNoGestionableAgendaIa | null;
}

/** Cuántas citas vigentes devuelve `citas` como mucho. */
export const MAXIMO_CITAS_VIGENTES_AGENDA_IA = 5;

export interface RespuestaCitasAgendaIa {
  /** `false` con la agenda de la IA apagada: entonces `citas` va vacía. */
  activa: boolean;
  /** Las vigentes, por hora. Hasta `MAXIMO_CITAS_VIGENTES_AGENDA_IA`. */
  citas: CitaVigenteAgendaIa[];
}

/** Cancelar una cita confirmada. Idempotente: repetirla con la reserva ya cancelada responde lo mismo. */
export interface PeticionCancelarAgendaIa {
  reservaId: string;
  conversacionId: string;
  leadId?: string | null;
  clienteId?: string | null;
}

/**
 * Por qué no se canceló o no se movió. En todos, la cita sigue como estaba:
 * - `agenda_apagada`, `no_encontrada`;
 * - `otra_persona`: la reserva no es de esta conversación ni de esta persona;
 * - `no_confirmada`: no está confirmada (una apartada se suelta con `liberar`);
 * - `pasado` y `dentro_del_margen` (decide una persona);
 * solo en reagendar:
 * - `nueva_no_apartada`: la reserva nueva no está apartada en esta conversación;
 * - `horario_ocupado`: la hora nueva ya no está libre (se revalidó): la nueva se libera y van `alternativas`.
 */
export const MOTIVOS_NO_CAMBIADA_AGENDA_IA = [
  'agenda_apagada',
  'no_encontrada',
  'otra_persona',
  'no_confirmada',
  'pasado',
  'dentro_del_margen',
  'nueva_no_apartada',
  'horario_ocupado',
] as const;
export type MotivoNoCambiadaAgendaIa = (typeof MOTIVOS_NO_CAMBIADA_AGENDA_IA)[number];

export type RespuestaCancelarAgendaIa =
  | {
      ok: true;
      reservaId: string;
      estado: 'liberada';
    }
  | { ok: false; motivo: MotivoNoCambiadaAgendaIa; estado: EstadoReservaAgendaIa | null };

/**
 * Mover una cita confirmada a otra hora: «conservar la cita anterior si el cambio no se completa» (requerimiento
 * 13). El agente aparta antes la hora nueva (`apartar`, con su clave) y pide el cambio con las dos reservas. El CRM:
 * 1. comprueba la anterior (como `cancelar`) y la nueva (apartada, de esta conversación);
 * 2. confirma la nueva (`reagendaDe` = la anterior, el mismo perfil) y libera la anterior con motivo `reagendada`.
 * Si algo falla, la anterior queda tal cual y la nueva se libera.
 */
export interface PeticionReagendarAgendaIa {
  /** La cita confirmada que se mueve. */
  reservaId: string;
  /** La reserva apartada con la hora nueva. */
  nuevaReservaId: string;
  conversacionId: string;
  leadId?: string | null;
  clienteId?: string | null;
}

export type RespuestaReagendarAgendaIa =
  | {
      ok: true;
      /** La reserva nueva, ya confirmada. */
      reservaId: string;
      inicio: string;
      fin: string;
      estado: 'confirmada';
      anteriorId: string;
    }
  | {
      ok: false;
      motivo: MotivoNoCambiadaAgendaIa;
      /** Solo con `horario_ocupado`: hasta 3 franjas válidas. */
      alternativas: FranjaAgendaIa[];
    };

//************************************************//
//****  API del panel (sesión del CRM)         ****//
//************************************************//

/**
 * Rutas del panel bajo `/api/agenda-ia`:
 * - `GET   ajustes` (ver) → `VistaAjustesAgendaIa`; `PATCH ajustes` (administrar) `CambioAjustesAgendaIa`
 * - `PUT   horario/:diaSemana` (administrar) `CambioHorarioAgendaIa` → `HorarioDiaAgendaIa`
 * - `GET   bloqueos?desde&hasta` (ver); `POST bloqueos` (administrar) `NuevoBloqueoAgendaIa`; `DELETE bloqueos/:id` (administrar)
 * - `GET   calendario?desde&dias` (ver) → `CalendarioAgendaIa`
 * - `GET   reservas?estado` (ver) → `ReservaAgendaIa[]`
 * - `POST  reservas/:id/{confirmar,rechazar,liberar}` (`cita:transicionar` + ver) `DecisionReservaAgendaIa`
 * - `GET   historial` (ver) → `CambioHistorialAgendaIa[]`
 */
export interface AjustesAgendaIa {
  activo: boolean;
  capacidadFranja: number;
  franjaMin: number;
  margenMin: number;
  horizonteDias: number;
  /** Horas que una reserva `apartada` espera a que la confirmen antes de caducar (048). */
  caducidadHoras: number;
  /**
   * (148): si un profesional no tiene horario cargado en «Agenda», ¿cuenta como disponible en todo el horario de la
   * negocio? Por defecto sí (como hasta hoy). Solo pesa en los servicios con «solo cuando atiende alguno de sus
   * profesionales».
   */
  profesionalSinHorarioDisponible: boolean;
  /** Horas que una cita del CRM puede quedarse sin confirmar antes de liberar el cupo (182). */
  horasLiberarCitas: number;
  /**
   * 182: con la agenda de la IA encendida, la IA deja confirmada la cita cuando tiene el cupo apartado y los datos
   * completos (`true`), o la aparta y una asesora la confirma (`false`, por defecto). El agente lo lee en cada turno.
   */
  iaConfirma: boolean;
  /**
   * 192: «Pedir abono para la asesoría si la cita es a más de `abonoDias` días». Apagado por defecto. `abonoValor` es en
   * pesos (`monto`) o un porcentaje del precio de la asesoría (`porcentaje`).
   */
  abonoActivo: boolean;
  abonoDias: number;
  abonoTipo: TipoAbonoAgendaIa;
  abonoValor: number;
  /** Nombre de quien los cambió por última vez; `null` si nunca se cambiaron. */
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

export type CambioAjustesAgendaIa = Partial<Pick<AjustesAgendaIa, 'activo' | 'capacidadFranja' | 'franjaMin' | 'margenMin' | 'horizonteDias' | 'caducidadHoras' | 'profesionalSinHorarioDisponible' | 'horasLiberarCitas' | 'iaConfirma' | 'abonoActivo' | 'abonoDias' | 'abonoTipo' | 'abonoValor'>>;

/** 0 es domingo y 6 es sábado. Horas `HH:MM` de Bogotá. Un día sin fila es un día sin atención. */
export interface HorarioDiaAgendaIa {
  diaSemana: number;
  activo: boolean;
  inicio: string;
  fin: string;
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

export interface CambioHorarioAgendaIa {
  activo: boolean;
  inicio: string;
  fin: string;
}

export interface VistaAjustesAgendaIa {
  zona: typeof ZONA_AGENDA_IA;
  ajustes: AjustesAgendaIa;
  /** Siempre siete, de domingo (0) a sábado (6). */
  horario: HorarioDiaAgendaIa[];
  /** Festivos nacionales de hoy en adelante (`FESTIVOS_NACIONALES` del CRM). No se quitan desde el panel. */
  festivosNacionales: string[];
  /** Último festivo que conoce el CRM: después, la IA no ofrece ningún día. */
  festivosConocidosHasta: string;
  /** 192: el precio de la asesoría (Inteligencia artificial › Asesoría), para calcular un abono en porcentaje; `null` sin precio. */
  precioAsesoriaCop?: number | null;
}

export interface BloqueoAgendaIa {
  id: string;
  fecha: string;
  /** `null` y `null`: el día completo. */
  desde: string | null;
  hasta: string | null;
  tipo: TipoBloqueoAgendaIa;
  motivo: string | null;
  creadoPor: string | null;
  creadoEn: string;
}

export interface NuevoBloqueoAgendaIa {
  fecha: string;
  desde?: string | null;
  hasta?: string | null;
  /** `bloqueo` por defecto. */
  tipo?: TipoBloqueoAgendaIa;
  motivo?: string | null;
}

export interface BloqueoResumenAgendaIa {
  id: string;
  tipo: TipoBloqueoAgendaIa;
  motivo: string | null;
}

export interface FranjaCalendarioAgendaIa {
  inicio: string;
  fin: string;
  /** `HH:MM` de Bogotá. */
  desde: string;
  hasta: string;
  ocupacion: number;
  capacidad: number;
  /** Por qué la IA no la ofrecería ahora, sin contar el interruptor general; `null` = la ofrecería. */
  motivo: MotivoAgendaIa | null;
  /** El bloqueo de esta franja, para desbloquearla con un clic. */
  bloqueo: BloqueoResumenAgendaIa | null;
}

export interface DiaCalendarioAgendaIa {
  fecha: string;
  diaSemana: number;
  /** Motivo del día entero (festivo, cierre, día off, bloqueado) o `null` si se atiende. */
  motivoDia: MotivoAgendaIa | null;
  /** Festivo nacional (`FESTIVOS_NACIONALES`): no se desbloquea con un clic. */
  festivoNacional: boolean;
  /** El bloqueo de día completo, para quitarlo con un clic. */
  bloqueoDia: BloqueoResumenAgendaIa | null;
  /** Las franjas del horario base del día (vacía si ese día no hay horario). */
  franjas: FranjaCalendarioAgendaIa[];
}

export interface CalendarioAgendaIa {
  zona: typeof ZONA_AGENDA_IA;
  activa: boolean;
  hoy: string;
  capacidad: number;
  franjaMin: number;
  /** Último festivo que conoce el CRM: los días posteriores salen `fuera_de_horizonte`. */
  festivosConocidosHasta: string;
  dias: DiaCalendarioAgendaIa[];
}

export interface ReservaAgendaIa {
  id: string;
  inicio: string;
  fin: string;
  estado: EstadoReservaAgendaIa;
  /** Se creó como escalamiento (`menos_de_margen`). */
  escalada: boolean;
  conversacionId: string;
  servicio: string | null;
  leadId: string | null;
  clienteId: string | null;
  /** MODULO-IA : el beneficiario a cuyo nombre está la reserva (la cita es para otra persona), o null. */
  beneficiarioId?: string | null;
  nota: string | null;
  creadaEn: string;
  /** Quien la confirmó, rechazó o liberó desde el panel; «Agente de IA» si la confirmó la IA. */
  decididaPor: string | null;
  decididaEn: string | null;
  /**
   * Solo en una `apartada`: cuándo caduca si nadie la confirma (`creadaEn` +
   * `caducidadHoras` de hoy); el trabajo la libera en su siguiente vuelta. En
   * cualquier otro estado, `null`.
   */
  caducaEn: string | null;
  /** Solo en una `liberada` (048): quién o qué soltó el cupo; `null` en las demás y en las liberadas antes de la 048. */
  motivoLiberacion: MotivoLiberacionAgendaIa | null;
  /** Solo en una `liberada`: cuándo se soltó el cupo (`liberada` no cambia más); `null` en las demás. */
  liberadaEn: string | null;
  /** (105): la cita confirmada que esta reserva reemplazó al reagendar. */
  reagendaDe?: string | null;
  /** 192: el abono que se pidió al apartar (`null`: no pide abono) y si ya se validó su pago. */
  abonoCop?: number | null;
  abonoEstado?: 'pendiente' | 'recibido' | null;
}

/** Nota opcional (hasta 300 caracteres, sin datos del cliente). Queda en la reserva y en la auditoría. */
export interface DecisionReservaAgendaIa {
  nota?: string | null;
}

/** Acciones que deja en `auditoria` (recurso `agenda_ia_*`). */
export const ACCIONES_AUDITORIA_AGENDA_IA = [
  'agenda_ia_ajustes_cambiados',
  'agenda_ia_horario_cambiado',
  'agenda_ia_bloqueo_creado',
  'agenda_ia_bloqueo_eliminado',
  'agenda_ia_reserva_apartada',
  'agenda_ia_reserva_escalada',
  'agenda_ia_reserva_confirmada',
  'agenda_ia_reserva_rechazada',
  'agenda_ia_reserva_liberada',
  // el cliente canceló o movió por el chat una cita confirmada.
  'agenda_ia_reserva_cancelada',
  'agenda_ia_reserva_reagendada',
  // la regla de un servicio (144).
  'agenda_ia_regla_servicio_cambiada',
  'agenda_ia_regla_servicio_quitada',
] as const;
export type AccionAuditoriaAgendaIa = (typeof ACCIONES_AUDITORIA_AGENDA_IA)[number];

export interface CambioHistorialAgendaIa {
  id: string;
  accion: AccionAuditoriaAgendaIa;
  recurso: string;
  recursoId: string | null;
  /** Nombre de la persona; `Agente de IA` cuando lo hizo el agente; `Sin registro` si la persona ya no existe. */
  actor: string;
  ocurridoEn: string;
  antes: Record<string, unknown> | null;
  despues: Record<string, unknown> | null;
}

//************************************************//
//****  Verificación del formato               ****//
//************************************************//

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function esMotivo(valor: unknown): valor is MotivoAgendaIa {
  return typeof valor === 'string' && (MOTIVOS_AGENDA_IA as readonly string[]).includes(valor);
}

function esEstado(valor: unknown): valor is EstadoReservaAgendaIa {
  return typeof valor === 'string' && (ESTADOS_RESERVA_AGENDA_IA as readonly string[]).includes(valor);
}

const ES_UUID_AGENDA_IA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Errores de forma de una franja (lista vacía = cumple el contrato). */
export function erroresFranjaAgendaIa(valor: unknown, ruta = 'franja'): string[] {
  if (!esObjeto(valor)) return [`${ruta}: no es un objeto`];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (claves !== 'cupoLibre,fin,inicio') errores.push(`${ruta}: claves ${claves}`);
  for (const campo of ['inicio', 'fin'] as const) {
    const texto = valor[campo];
    if (typeof texto !== 'string' || !FORMATO_INSTANTE_AGENDA_IA.test(texto)) errores.push(`${ruta}.${campo}: formato`);
  }
  if (typeof valor.inicio === 'string' && typeof valor.fin === 'string' && Date.parse(valor.fin) <= Date.parse(valor.inicio)) {
    errores.push(`${ruta}: fin no es posterior a inicio`);
  }
  if (typeof valor.cupoLibre !== 'number' || !Number.isInteger(valor.cupoLibre) || valor.cupoLibre < 1) errores.push(`${ruta}.cupoLibre`);
  return errores;
}

function erroresAlternativas(valor: unknown, ruta: string): string[] {
  if (!Array.isArray(valor)) return [`${ruta}: no es una lista`];
  const errores = valor.flatMap((franja, i) => erroresFranjaAgendaIa(franja, `${ruta}[${i}]`));
  if (valor.length > LIMITES_AGENDA_IA.alternativas) errores.push(`${ruta}: más de ${LIMITES_AGENDA_IA.alternativas}`);
  return errores;
}

export function erroresRespuestaFranjasAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  // `reglaServicio` solo va cuando el servicio tiene regla propia.: `sinHorarioProfesionales`, solo
  // cuando se quedó sin cupos porque ninguno de sus profesionales tiene horario cargado.
  const claves = Object.keys(valor).filter(k => k !== 'reglaServicio' && k !== 'sinHorarioProfesionales').sort().join(',');
  if (claves !== 'activa,franjas,motivo,zona') errores.push(`claves ${Object.keys(valor).sort().join(',')}`);
  if ('reglaServicio' in valor) {
    const r = valor.reglaServicio;
    if (!esObjeto(r) || typeof r.resumen !== 'string' || !r.resumen.trim() || r.resumen.length > 300) errores.push('reglaServicio');
  }
  if ('sinHorarioProfesionales' in valor) {
    const s = valor.sinHorarioProfesionales;
    const bien = esObjeto(s) && typeof s.servicio === 'string' && s.servicio.trim().length > 0 && s.servicio.length <= LIMITES_AGENDA_IA.largoServicio
      && Array.isArray(s.profesionales) && s.profesionales.length <= 50 && s.profesionales.every(n => typeof n === 'string' && n.length <= 200);
    if (!bien) errores.push('sinHorarioProfesionales');
    else if (Array.isArray(valor.franjas) && valor.franjas.length > 0) errores.push('sinHorarioProfesionales con franjas');
  }
  if (typeof valor.activa !== 'boolean') errores.push('activa');
  if (valor.zona !== ZONA_AGENDA_IA) errores.push('zona');
  if (valor.activa === true && valor.motivo !== null) errores.push('motivo con la agenda activa');
  if (valor.activa === false && valor.motivo !== 'agenda_apagada') errores.push('motivo con la agenda apagada');
  if (!Array.isArray(valor.franjas)) errores.push('franjas');
  else {
    errores.push(...valor.franjas.flatMap((franja, i) => erroresFranjaAgendaIa(franja, `franjas[${i}]`)));
    if (valor.activa === false && valor.franjas.length > 0) errores.push('franjas con la agenda apagada');
  }
  return errores;
}

export function erroresRespuestaValidarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (claves !== 'alternativas,escalarAPersona,motivo,valida') errores.push(`claves ${claves}`);
  if (typeof valor.valida !== 'boolean') errores.push('valida');
  if (valor.valida === true && valor.motivo !== null) errores.push('motivo con valida');
  if (valor.valida === false && !esMotivo(valor.motivo)) errores.push('motivo');
  if (valor.escalarAPersona !== (valor.motivo === MOTIVO_ESCALAR_AGENDA_IA)) errores.push('escalarAPersona');
  errores.push(...erroresAlternativas(valor.alternativas, 'alternativas'));
  return errores;
}

export function erroresRespuestaApartarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (valor.ok === true) {
    // 192: `abono` es opcional (solo si la regla del abono aplica a esta cita).
    if (claves !== 'estado,fin,inicio,ok,reservaId' && claves !== 'abono,estado,fin,inicio,ok,reservaId') errores.push(`claves ${claves}`);
    if (valor.abono !== undefined && (!esObjeto(valor.abono) || typeof valor.abono.montoCop !== 'number' || typeof valor.abono.dias !== 'number')) errores.push('abono');
    if (typeof valor.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(valor.reservaId)) errores.push('reservaId');
    for (const campo of ['inicio', 'fin'] as const) {
      const texto = valor[campo];
      if (typeof texto !== 'string' || !FORMATO_INSTANTE_AGENDA_IA.test(texto)) errores.push(`${campo}: formato`);
    }
    if (!esEstado(valor.estado)) errores.push('estado');
  } else if (valor.ok === false) {
    if (claves !== 'alternativas,escalarAPersona,motivo,ok,reservaId') errores.push(`claves ${claves}`);
    if (!esMotivo(valor.motivo)) errores.push('motivo');
    if (valor.escalarAPersona !== (valor.motivo === MOTIVO_ESCALAR_AGENDA_IA)) errores.push('escalarAPersona');
    if (valor.reservaId !== null && (typeof valor.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(valor.reservaId))) errores.push('reservaId');
    if (valor.reservaId !== null && valor.motivo !== MOTIVO_ESCALAR_AGENDA_IA) errores.push('reservaId sin escalar');
    errores.push(...erroresAlternativas(valor.alternativas, 'alternativas'));
  } else {
    errores.push('ok');
  }
  return errores;
}

function esParteDelPerfil(valor: unknown): valor is ParteDelPerfilAgendaIa {
  return typeof valor === 'string' && (PARTES_PERFIL_AGENDA_IA as readonly string[]).includes(valor);
}

function esMotivoNoConfirmada(valor: unknown): valor is MotivoNoConfirmadaAgendaIa {
  return typeof valor === 'string' && (MOTIVOS_NO_CONFIRMADA_AGENDA_IA as readonly string[]).includes(valor);
}

/** Errores de forma de una petición de confirmar (lista vacía = cumple el contrato). La usa el CRM para responder 422. */
export function erroresPeticionConfirmarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (claves !== 'conversacionId,perfil,reservaId') errores.push(`claves ${claves}`);
  if (typeof valor.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(valor.reservaId)) errores.push('reservaId');
  if (typeof valor.conversacionId !== 'string' || !/^[0-9]{1,20}$/.test(valor.conversacionId)) errores.push('conversacionId');
  if (!Array.isArray(valor.perfil)) errores.push('perfil: no es una lista');
  else {
    valor.perfil.forEach((parte, i) => {
      if (!esParteDelPerfil(parte)) errores.push(`perfil[${i}]`);
    });
    if (new Set(valor.perfil).size !== valor.perfil.length) errores.push('perfil: repetidas');
  }
  return errores;
}

export function erroresRespuestaConfirmarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (valor.ok === true) {
    if (claves !== 'estado,fin,inicio,ok,reservaId') errores.push(`claves ${claves}`);
    if (typeof valor.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(valor.reservaId)) errores.push('reservaId');
    for (const campo of ['inicio', 'fin'] as const) {
      const texto = valor[campo];
      if (typeof texto !== 'string' || !FORMATO_INSTANTE_AGENDA_IA.test(texto)) errores.push(`${campo}: formato`);
    }
    if (valor.estado !== 'confirmada') errores.push('estado');
  } else if (valor.ok === false) {
    if (claves !== 'alternativas,estado,faltan,motivo,ok') errores.push(`claves ${claves}`);
    if (!esMotivoNoConfirmada(valor.motivo)) errores.push('motivo');
    if (valor.estado !== null && !esEstado(valor.estado)) errores.push('estado');
    if (valor.estado !== null && (valor.motivo === 'no_encontrada' || valor.motivo === 'otra_conversacion')) errores.push('estado de una reserva ajena');
    // (O2): `no_apartada` puede venir con `apartada` (la hora la bloqueó o la cerró el panel después de apartar).
    errores.push(...erroresAlternativas(valor.alternativas, 'alternativas'));
    const conAlternativas = ['no_apartada', 'pasado'];
    if (Array.isArray(valor.alternativas) && valor.alternativas.length > 0 && !conAlternativas.includes(String(valor.motivo))) {
      errores.push('alternativas con un motivo que no las lleva');
    }
    if (!Array.isArray(valor.faltan)) errores.push('faltan: no es una lista');
    else {
      valor.faltan.forEach((parte, i) => {
        if (!(PARTES_REQUERIDAS_AGENDA_IA as readonly unknown[]).includes(parte)) errores.push(`faltan[${i}]`);
      });
      if (valor.motivo === 'datos_incompletos' && valor.faltan.length === 0) errores.push('datos_incompletos sin faltan');
      if (valor.motivo !== 'datos_incompletos' && valor.faltan.length > 0) errores.push('faltan sin datos_incompletos');
    }
  } else {
    errores.push('ok');
  }
  return errores;
}

/** errores de forma de `RespuestaCitasAgendaIa` (lista vacía = cumple). Sin datos del cliente en los mensajes. */
export function erroresRespuestaCitasAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  if (typeof valor.activa !== 'boolean') errores.push('activa');
  if (!Array.isArray(valor.citas)) return [...errores, 'citas: no es una lista'];
  if (valor.citas.length > MAXIMO_CITAS_VIGENTES_AGENDA_IA) errores.push('citas: demasiadas');
  valor.citas.forEach((c, i) => {
    if (!esObjeto(c)) return void errores.push(`citas[${i}]`);
    if (typeof c.id !== 'string' || !/^(reserva:[0-9a-f-]{36})$/i.test(c.id)) errores.push(`citas[${i}].id`);
    if (c.reservaId !== null && (typeof c.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(c.reservaId))) errores.push(`citas[${i}].reservaId`);
    for (const campo of ['inicio', 'fin'] as const) if (typeof c[campo] !== 'string' || !FORMATO_INSTANTE_AGENDA_IA.test(c[campo] as string)) errores.push(`citas[${i}].${campo}`);
    if (typeof c.gestionable !== 'boolean') errores.push(`citas[${i}].gestionable`);
    if (c.gestionable === true && c.motivoNoGestionable !== null) errores.push(`citas[${i}].motivoNoGestionable`);
    if (c.gestionable === false && !(MOTIVOS_CITA_NO_GESTIONABLE_AGENDA_IA as readonly unknown[]).includes(c.motivoNoGestionable)) errores.push(`citas[${i}].motivoNoGestionable`);
  });
  return errores;
}

/** errores de forma de `RespuestaCancelarAgendaIa`. */
export function erroresRespuestaCancelarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  if (valor.ok === true) {
    const errores: string[] = [];
    if (typeof valor.reservaId !== 'string' || !ES_UUID_AGENDA_IA.test(valor.reservaId)) errores.push('reservaId');
    if (valor.estado !== 'liberada') errores.push('estado');
    return errores;
  }
  if (valor.ok !== false) return ['ok'];
  const errores: string[] = [];
  if (!(MOTIVOS_NO_CAMBIADA_AGENDA_IA as readonly unknown[]).includes(valor.motivo)) errores.push('motivo');
  if (valor.estado !== null && !esEstado(valor.estado)) errores.push('estado');
  return errores;
}

/** errores de forma de `RespuestaReagendarAgendaIa`. */
export function erroresRespuestaReagendarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  if (valor.ok === true) {
    const errores: string[] = [];
    for (const campo of ['reservaId', 'anteriorId'] as const) if (typeof valor[campo] !== 'string' || !ES_UUID_AGENDA_IA.test(valor[campo] as string)) errores.push(campo);
    for (const campo of ['inicio', 'fin'] as const) if (typeof valor[campo] !== 'string' || !FORMATO_INSTANTE_AGENDA_IA.test(valor[campo] as string)) errores.push(`${campo}: formato`);
    if (valor.estado !== 'confirmada') errores.push('estado');
    return errores;
  }
  if (valor.ok !== false) return ['ok'];
  const errores: string[] = [];
  if (!(MOTIVOS_NO_CAMBIADA_AGENDA_IA as readonly unknown[]).includes(valor.motivo)) errores.push('motivo');
  errores.push(...erroresAlternativas(valor.alternativas, 'alternativas'));
  return errores;
}

export function erroresRespuestaLiberarAgendaIa(valor: unknown): string[] {
  if (!esObjeto(valor)) return ['no es un objeto'];
  const errores: string[] = [];
  const claves = Object.keys(valor).sort().join(',');
  if (claves !== 'estado,ok') errores.push(`claves ${claves}`);
  if (typeof valor.ok !== 'boolean') errores.push('ok');
  if (!esEstado(valor.estado)) errores.push('estado');
  if (valor.ok === true && valor.estado !== 'liberada') errores.push('ok sin liberar');
  return errores;
}
