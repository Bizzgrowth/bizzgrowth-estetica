import type { AbonoCita } from './modelo';

/**
 * «Agendadas hoy», en Supervisión: el reporte de las asesorías agendadas que el contact center arma a mano cada hora
 * cliente, quién agendó, fecha y hora de la cita, profesional, abono y hora en que se agendó.
 *
 * Contrato entre `backend/src/modulos/supervision/agendadas.ts` (`GET /api/ejecutivo/agendadas`, permiso
 * `panel:ejecutivo`, el de la página de Supervisión) y `frontend-crm/src/app/paginas/panel/ejecutivo/agendadas.component.ts`.
 *
 * Qué cuenta como agendada: la definición única propuesta en «Cuadre de los indicadores del CRM»  (reserva de la IA
 * confirmada, etiqueta «cita-agendada» o paso a mano a una etapa de asesoría), más la cita de asesoría creada en el
 * CRM. La etiqueta se ve por el paso que el pipeline automático hace a «Asesoría» al aparecer (Chatwoot no guarda a qué
 * hora se puso).
 */

/** De dónde sale cada agendamiento. */
export const FUENTES_AGENDADA = ['cita', 'agenda_ia', 'pipeline', 'etiqueta'] as const;
export type FuenteAgendada = (typeof FUENTES_AGENDADA)[number];

export const NOMBRE_FUENTE_AGENDADA: Readonly<Record<FuenteAgendada, string>> = {
  cita: 'Cita del CRM',
  agenda_ia: 'Agenda de la IA',
  pipeline: 'Pipeline',
  etiqueta: 'Etiqueta en Chatwoot',
};

/** La frase que la pantalla muestra para decir qué cuenta. */
export const DEFINICION_AGENDADAS =
  'Cuenta como agendada, el día en que se agenda, una cita de asesoría creada en el CRM (la cree quien la cree), una reserva de la IA confirmada, el paso a mano a una etapa de asesoría del pipeline o la etiqueta «cita-agendada». No cuentan las citas canceladas o liberadas.';

/** Días que se pueden pedir de una vez. */
export const DIAS_MAXIMOS_AGENDADAS = 31;
/** Filas que devuelve una consulta como mucho; si hay más, la vista lo dice. */
export const FILAS_MAXIMAS_AGENDADAS = 2000;
/** Valor del filtro «quién agendó» para la IA (las personas van por su id). */
export const QUIEN_IA = 'ia';
/** Valor del filtro de línea para lo que no tiene línea conocida. */
export const LINEA_SIN_DATO = 'sin-linea';

/** Una asesoría agendada: una persona, un día. Varias señales del mismo día de la misma persona son una sola fila. */
export interface AgendadaFila {
  /** Estable para la misma persona y el mismo día (para la lista del panel). */
  clave: string;
  /** Nombre de la ficha del CRM. `null` si la ficha ya no existe. */
  cliente: string | null;
  /** `ia` o el id de la persona del equipo; `null` si no se sabe quién (la etiqueta puesta en Chatwoot). */
  quienId: string | null;
  /** «La IA», el nombre de la persona o «Sin dato». */
  quien: string;
  /** La persona que confirmó la reserva de la IA, si no la confirmó la IA. */
  confirmoNombre: string | null;
  /** Cuándo se agendó (la primera señal del día), ISO. */
  agendadaEn: string;
  /** Fecha y hora de la cita, ISO; `null` si no hay cita ni reserva (solo el paso del pipeline o la etiqueta). */
  citaInicio: string | null;
  profesional: string | null;
  /** Solo con una cita del CRM o una ficha de cliente; `null` si no hay dónde mirar. */
  abono: AbonoCita | null;
  /** Suma de los pagos validados por una persona, en pesos. */
  abonadoCop: number;
  /** Bandeja de Chatwoot; `null` si no se pudo saber. */
  lineaId: number | null;
  lineaNombre: string | null;
  fuentes: FuenteAgendada[];
}

export interface OpcionAgendadas {
  valor: string;
  nombre: string;
}

export interface ConteoAgendadas {
  valor: string;
  nombre: string;
  total: number;
}

export interface AgendadasVista {
  desde: string;
  hasta: string;
  /** El filtro aplicado: id de la bandeja, `sin-linea` o vacío (todas). */
  linea: string;
  /** El filtro aplicado: `ia`, el id de una persona o vacío (todos). */
  quien: string;
  definicion: string;
  /** Si el CRM está leyendo Chatwoot: sin eso, la línea sale sin dato. */
  lineasDisponibles: boolean;
  aviso: string | null;
  /** Se llegó al tope de filas. */
  recortada: boolean;
  /** Costo de la asesoría configurado en la cuenta (lo que cancela), o `null`. */
  valorAsesoriaCop: number | null;
  totales: {
    agendadas: number;
    porIa: number;
    porPersonas: number;
    sinDato: number;
    conAbono: number;
    abonadoCop: number;
    porQuien: ConteoAgendadas[];
    porLinea: ConteoAgendadas[];
  };
  /** Opciones de los filtros, sacadas del rango sin filtrar (para que el selector no se vacíe al filtrar). */
  opcionesLinea: OpcionAgendadas[];
  opcionesQuien: OpcionAgendadas[];
  filas: AgendadaFila[];
  calculadoEn: string;
}

/**
 * «Si abonó o no», leído de los pagos: solo `validado` es abono, porque un pago espera a que lo valide una
 * persona. Un solo lugar para la agenda y para «Agendadas hoy».
 */
export function abonoSegunPagos(p: { hayValidado: boolean; hayPorValidar: boolean; hayIniciado: boolean }): AbonoCita {
  if (p.hayValidado) return 'validado';
  if (p.hayPorValidar) return 'por_validar';
  if (p.hayIniciado) return 'enlace_enviado';
  return 'sin_pago';
}


//*********************************//
//****  Envío por correo (182)   ****//
//*********************************//

/**
 * «Enviar este reporte por correo» en «Agendadas hoy»: cada hora (entre `horaDesde` y `horaHasta`, incluidas) o cada día
 * (a las `horaDesde`), hora de Bogotá, a una lista de correos. Apagado por defecto. El correo va por la cola de los avisos
 * (la que toma el monitoreo del servidor) y no lleva nombres de clientes: cuántas, quién agendó, la cita, el
 * profesional, la línea y el abono. Lo ven y lo cambian quienes tienen Supervisión (Auditoría, solo lo ve).
 * `GET|PUT /api/ejecutivo/agendadas/envio`.
 */
export const FRECUENCIAS_ENVIO_AGENDADAS = ['hora', 'dia'] as const;
export type FrecuenciaEnvioAgendadas = (typeof FRECUENCIAS_ENVIO_AGENDADAS)[number];

/** Filas de agendamientos que caben en un correo; el resto se ve en el CRM. */
export const FILAS_CORREO_AGENDADAS = 40;

export interface EnvioAgendadas {
  activo: boolean;
  frecuencia: FrecuenciaEnvioAgendadas;
  /** Cada hora: la primera hora del día en que sale. Cada día: la hora en que sale. 0 a 23, hora de Bogotá. */
  horaDesde: number;
  /** Cada hora: la última hora del día en que sale (incluida). Cada día no se usa. */
  horaHasta: number;
  destinatarios: string[];
}

export interface EnvioAgendadasVista extends EnvioAgendadas {
  maximo: number;
  actualizadoPor: string | null;
  actualizadoEn: string | null;
  /** La última vez que se dejó un correo en la cola, ISO; `null` si nunca. */
  ultimoEnvio: string | null;
}

/** Con lo que nace: apagado, una vez al día a las 7:00 p. m., sin correos. */
export const ENVIO_AGENDADAS_POR_DEFECTO: EnvioAgendadas = { activo: false, frecuencia: 'dia', horaDesde: 19, horaHasta: 19, destinatarios: [] };

/** «7:00 a. m.», «12:00 m.», «3:00 p. m.» para una hora de 0 a 23. Pura. */
export function horaEnPalabras(hora: number): string {
  if (hora === 12) return '12:00 m.';
  const h = hora % 12 === 0 ? 12 : hora % 12;
  return `${h}:00 ${hora < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «Cuando… entonces…»: lo que va a pasar con estos ajustes, en palabras. Pura. */
export function resumenEnvioAgendadas(e: EnvioAgendadas): string {
  if (!e.activo) return 'Apagado: el reporte no se envía por correo.';
  const cuantos = e.destinatarios.length;
  const a = cuantos === 0 ? 'a nadie todavía (agrega al menos un correo)' : cuantos === 1 ? 'a 1 correo' : `a ${cuantos} correos`;
  if (e.frecuencia === 'dia') return `Cada día a las ${horaEnPalabras(e.horaDesde)} sale el reporte de lo agendado ese día ${a}.`;
  return e.horaDesde === e.horaHasta
    ? `Cada día a las ${horaEnPalabras(e.horaDesde)} sale el reporte de lo agendado hasta esa hora ${a}.`
    : `Cada hora en punto, de ${horaEnPalabras(e.horaDesde)} a ${horaEnPalabras(e.horaHasta)}, sale el reporte de lo agendado en el día ${a}.`;
}
