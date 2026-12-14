import type { Canal } from './modelo';

/**
 * DASHBOARD-METRICAS: las cifras y gráficas del Dashboard en una
 * sola respuesta, `GET /api/panel/metricas?dias=7|14|30`.
 *
 * No define leads, SLA, clientes ni citas: los cita. Cada sección se calcula
 * con la misma definición y el mismo alcance por rol que la API que la
 * alimentaba antes en el Dashboard, y llega en `null` si quien pide no tiene
 * el permiso de esa API. La ruta pide el permiso del módulo Dashboard,
 * `cliente:leer`: sin él responde 403.
 * - `leads`, `embudo`, `conversion`: `lead:leer` (antes `GET /api/conversaciones/leads`);
 * - `porCanal`, `sla`: `lead:leer` (antes `GET /api/scoring/panel-leads`, con su alcance `todo`/`propio`);
 * - `clientes`: `cliente:leer` (el total de la cuenta);
 * - `citasHoy`: `cita:leer` (antes `GET /api/agenda/citas` del día).
 *
 * Todas las fechas son días de Bogotá (la zona horaria del negocio), en `AAAA-MM-DD`.
 */

/** Periodos del selector, en días; el último día del periodo es hoy. */
export const PERIODOS_DASHBOARD = [7, 14, 30] as const;
export type PeriodoDashboard = (typeof PERIODOS_DASHBOARD)[number];
export const PERIODO_DASHBOARD_POR_DEFECTO: PeriodoDashboard = 14;

/** Etapas del embudo, en orden. Todas cuentan la misma cohorte: los leads que entraron en el periodo. */
export const ETAPAS_EMBUDO_DASHBOARD = ['nuevos', 'contactados', 'asesoria_agendada', 'asistieron', 'clientes'] as const;
export type EtapaEmbudoDashboard = (typeof ETAPAS_EMBUDO_DASHBOARD)[number];
export const NOMBRE_ETAPA_EMBUDO_DASHBOARD: Record<EtapaEmbudoDashboard, string> = {
  nuevos: 'Leads nuevos',
  contactados: 'Contactados',
  asesoria_agendada: 'Asesoría agendada',
  asistieron: 'Asistieron',
  clientes: 'Clientes',
};

/** Colores fijos por canal en la dona: no dependen de los datos ni del orden. Decididos por el usuario. */
export const COLOR_CANAL_DASHBOARD: Record<Canal, string> = {
  whatsapp: '#B0577A',
  instagram: '#C9A46A',
  referido: '#7A3E58',
  local: '#E7C9A0',
  facebook: '#D08BA5',
};

export interface PuntoSerieLeadsDashboard {
  /** Día de Bogotá, `AAAA-MM-DD`. */
  fecha: string;
  leads: number;
}

export interface EtapaEmbudoDashboardVista {
  etapa: EtapaEmbudoDashboard;
  /** Leads de la cohorte que llegaron a esta etapa o a una posterior: nunca más que la etapa anterior. */
  cantidad: number;
}

export interface MetricasDashboard {
  periodo: PeriodoDashboard;
  /** Primer día del periodo (incluido), día de Bogotá. */
  desde: string;
  /** Último día del periodo (incluido): hoy en Bogotá. */
  hasta: string;
  /** Instante del cálculo, ISO 8601. */
  generadoEn: string;
  leads: {
    /** Exactamente `periodo` puntos, del más antiguo a hoy, con los días sin leads en 0. */
    serie: PuntoSerieLeadsDashboard[];
    /** Leads que entraron en el periodo. */
    total: number;
    /** Leads que entraron en los `periodo` días inmediatamente anteriores a `desde`. */
    totalAnterior: number;
    /** `total / periodo`, redondeado a 1 decimal. */
    promedioDiario: number;
  } | null;
  /** Las 5 etapas de `ETAPAS_EMBUDO_DASHBOARD`, en ese orden, con cantidades que nunca suben. */
  embudo: EtapaEmbudoDashboardVista[] | null;
  conversion: {
    /** Leads de la cohorte (= `embudo[0].cantidad`). */
    leads: number;
    /** De esos, los que ya son clientes (= última etapa del embudo). */
    clientes: number;
    /** 0–100, redondeado a 1 decimal; 0 si `leads` es 0. */
    porcentaje: number;
  } | null;
  /** Leads activos por canal: los 5 de `CANALES`, en ese orden, también los que están en 0. */
  porCanal: { canal: Canal; cantidad: number }[] | null;
  /** Leads por atender según el SLA de primera respuesta (mismos grupos que `GRUPOS_SLA_PANEL`). */
  sla: { vencidos: number; porVencer: number; aTiempo: number } | null;
  /**
   * Clientes registrados (el mismo total que hoy da el resumen del panel). `propios`: quien mira ve solo las suyas
   * (ámbito «propios»: las que creó, agendó o atiende) y el total cuenta solo esas.
   */
  clientes: { total: number; propios?: boolean } | null;
  /** Citas de hoy; `total` puede ser mayor que la suma si hay citas en otros estados. */
  citasHoy: { total: number; confirmadas: number; porConfirmar: number } | null;
}
