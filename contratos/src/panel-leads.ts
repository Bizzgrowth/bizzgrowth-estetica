import type { EstadoSla, NivelLead } from './modelo';

/**
 * E-P3L ·: panel de leads por temperatura, antigüedad y
 * estado de SLA (vista operativa de la coordinación, solo lectura).
 *
 * No define temperatura ni SLA: los cita. La temperatura es la del scoring
 * (`NivelLead`, /004) y el estado del SLA es `EstadoSla` de la
 * primera respuesta (avisos al 50 / 100 / 150 %). Esta vista solo
 * los agrupa en tres secciones: «SLA vencido» junta `vencido` y `critico`.
 */

/** Las tres secciones del panel, en el orden en que se muestran: lo vencido primero. */
export const GRUPOS_SLA_PANEL = ['vencido', 'por_vencer', 'a_tiempo'] as const;
export type GrupoSlaPanel = (typeof GRUPOS_SLA_PANEL)[number];

/** Temperaturas en el orden del pipeline: caliente, tibio, frío. */
export const NIVELES_PANEL: readonly NivelLead[] = ['caliente', 'tibio', 'frio'];

/** Valor de `asesora` para pedir los leads que nadie tiene asignados. */
export const SIN_ASIGNAR = 'sin-asignar';

/**
 * Qué ve quien pide el panel:
 * - `todo`: la jefatura (`panel:ejecutivo`), que filtra por cualquier asesora o equipo;
 * - `propio`: el resto, que ve sus leads y los que nadie tiene asignados, y
 *   solo filtra por sí misma, por «sin asignar» o por un equipo del que es miembro.
 */
export type AlcancePanelLeads = 'todo' | 'propio';

export interface AsesoraPanel {
  id: string;
  nombre: string;
}

/** Un lead activo en el panel. */
export interface FilaPanelLeads {
  leadId: string;
  nombre: string;
  canal: string;
  estado: string;
  nivel: NivelLead;
  score: number;
  /** Estado del SLA de primera respuesta, el mismo que pinta el pipeline. */
  sla: EstadoSla;
  grupo: GrupoSlaPanel;
  /** % del SLA consumido; `null` si ya tuvo primera respuesta (el reloj se detuvo). */
  porcentajeSla: number | null;
  /** Cuándo vence el SLA; `null` si ya tuvo primera respuesta. */
  slaVenceEn: string | null;
  primeraRespuestaEn: string | null;
  creadoEn: string;
  /** Minutos desde la creación. */
  minutosDesdeCreacion: number;
  /** Días de calendario de Bogotá desde la creación (0 = hoy). */
  diasDesdeCreacion: number;
  /** Lo más reciente de: primera respuesta, última gestión registrada y última actividad de WhatsApp. */
  ultimoContactoEn: string | null;
  /** Días de calendario de Bogotá desde el último contacto; `null` si nunca hubo. */
  diasDesdeUltimoContacto: number | null;
  asesora: AsesoraPanel | null;
  esDemo: boolean;
}

/** Volumen y antigüedad de una temperatura. */
export interface ResumenTemperaturaPanel {
  nivel: NivelLead;
  total: number;
  /** Promedio de días de calendario de Bogotá desde la creación, con un decimal; `null` sin leads. */
  diasPromedio: number | null;
  /** El más antiguo, en días de calendario de Bogotá; `null` sin leads. */
  diasMaximo: number | null;
  /** Leads sin ningún contacto registrado. */
  sinContacto: number;
}

/** Carga por asesora; `asesora: null` es «sin asignar». */
export interface CargaAsesoraPanel {
  asesora: AsesoraPanel | null;
  total: number;
  vencidos: number;
  porVencer: number;
  calientes: number;
}

export interface FiltrosPanelLeads {
  /** Id de la asesora o {@link SIN_ASIGNAR}. */
  asesora: string | null;
  equipo: string | null;
}

export interface PanelLeadsVista {
  generadoEn: string;
  /** Minutos del SLA de primera respuesta de la cuenta (`umbrales_scoring`). */
  slaMinutos: number;
  alcance: AlcancePanelLeads;
  filtros: FiltrosPanelLeads;
  /** Conteo por celda: temperatura × sección del SLA. */
  matriz: Record<NivelLead, Record<GrupoSlaPanel, number>>;
  porTemperatura: ResumenTemperaturaPanel[];
  carga: CargaAsesoraPanel[];
  /** Ordenados: lo vencido primero (más consumido antes), luego por vencer y a tiempo; a igualdad, caliente antes y el más antiguo antes. */
  items: FilaPanelLeads[];
  total: number;
  /** Hubo más leads activos que el tope de la consulta: los conteos son de los primeros. */
  truncado: boolean;
  /** Para los filtros del panel, ya acotados al alcance. */
  opciones: { asesoras: AsesoraPanel[]; equipos: { id: string; nombre: string }[] };
}
