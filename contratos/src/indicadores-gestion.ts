import { NOMBRE_DIA_SEMANA } from './disparadores';
/**
 * «Indicadores de gestión» en Supervisión (migración 191): servicio más frecuente, aceptación de la primera
 * sesión, deserción, % de ítems realizados por servicio, aceptación de órdenes y el recorrido de la asesoría
 * (asesoría → asistió → orden → pago → algo realizado). Salen de las citas, las órdenes y los pagos del CRM y nunca cuentan lo marcado como demostración. `GET /api/ejecutivo/indicadores-gestion?dias=…`.
 *
 * Y el resumen semanal por correo (`GET|PUT /api/ejecutivo/reporte-semanal`): un día y una hora de la semana, a una
 * lista de correos, apagado por defecto. Va por la misma cola de correos que «Agendadas hoy», sin nombres de clientes.
 */

/** Los periodos que se eligen en la pantalla, en días hasta hoy (incluido). */
export const PERIODOS_INDICADORES = [30, 90, 180, 365] as const;
export type PeriodoIndicadores = (typeof PERIODOS_INDICADORES)[number];
export const PERIODO_INDICADORES_POR_DEFECTO: PeriodoIndicadores = 90;

/** Días sin nada realizado tras los que una orden empezada cuenta como abandonada; el negocio lo cambia. */
export const DIAS_DESERCION_POR_DEFECTO = 60;
export const DIAS_DESERCION_MIN = 14;
export const DIAS_DESERCION_MAX = 365;

/** Servicios que se muestran (los de más movimiento). */
export const MAX_SERVICIOS_INDICADORES = 12;

/** Una proporción: cuántos cumplen de cuántos, y el % con un decimal (`null` si no hay base). */
export interface Proporcion {
  cumplen: number;
  base: number;
  porcentaje: number | null;
}

export interface ServicioIndicador {
  id: string;
  nombre: string;
  /** Ítems de orden de este servicio marcados como realizados dentro del periodo. */
  realizadosPeriodo: number;
  /** De las órdenes emitidas en el periodo: ítems de este servicio y cuántos ya se realizaron. */
  items: Proporcion;
}

export type PasoRecorrido = 'asesorías' | 'asistieron' | 'con_orden' | 'con_pago' | 'con_realizado';
export const PASOS_RECORRIDO: readonly PasoRecorrido[] = ['asesorías', 'asistieron', 'con_orden', 'con_pago', 'con_realizado'];
export const NOMBRE_PASO_RECORRIDO: Readonly<Record<PasoRecorrido, string>> = {
  asesorías: 'Asesorías',
  asistieron: 'Asistieron',
  con_orden: 'Con orden',
  con_pago: 'Con pago',
  con_realizado: 'Con algo realizado',
};

export interface IndicadoresGestionVista {
  dias: number;
  /** AAAA-MM-DD, días de Bogotá, ambos incluidos. */
  desde: string;
  hasta: string;
  diasDesercion: number;
  /** El que más veces se realizó en el periodo; `null` si no se realizó ninguno. */
  masFrecuente: { nombre: string; veces: number } | null;
  primeraSesion: Proporcion;
  desercion: Proporcion;
  aceptacionOrdenes: Proporcion;
  /** Todos los ítems de las órdenes emitidas en el periodo. */
  itemsRealizados: Proporcion;
  servicios: ServicioIndicador[];
  /** Cada paso incluye a los que llegaron más lejos: nunca sube. */
  recorrido: { paso: PasoRecorrido; cantidad: number }[];
  calculadoEn: string;
}

export type IndicadorGestion = 'mas_frecuente' | 'primera_sesion' | 'desercion' | 'aceptacion_ordenes' | 'items' | 'recorrido';

/**
 * La definición de cada indicador en una línea: fórmula, fuente y periodo. La misma en la pantalla y en el correo.
 * `dias` es el plazo de deserción vigente.
 */
export function definicionIndicador(i: IndicadorGestion, diasDesercion: number = DIAS_DESERCION_POR_DEFECTO): string {
  switch (i) {
    case 'mas_frecuente':
      return 'El servicio con más ítems de orden marcados como realizados con fecha dentro del periodo. Fuente: órdenes de servicio del CRM.';
    case 'primera_sesion':
      return 'Asesorías del periodo a las que el cliente asistió y en las que ese mismo día se realizó algo (un ítem de orden marcado como realizado o una cita de servicio a la que asistió) ÷ asesorías a las que asistió. Fuente: citas y órdenes del CRM.';
    case 'desercion':
      return `Órdenes emitidas en el periodo que ya empezaron (al menos un ítem realizado), tienen ítems pendientes y llevan más de ${diasDesercion} días sin nada realizado ÷ órdenes emitidas en el periodo que ya empezaron. Las órdenes recientes todavía no alcanzan el plazo. Fuente: órdenes de servicio del CRM.`;
    case 'aceptacion_ordenes':
      return 'Órdenes emitidas en el periodo con un pago validado por una persona unido a la orden o con al menos un ítem realizado ÷ órdenes emitidas en el periodo. Las anuladas no cuentan. Fuente: órdenes y pagos del CRM.';
    case 'items':
      return 'De las órdenes emitidas en el periodo (sin anuladas), ítems marcados como realizados ÷ todos sus ítems, por servicio. Fuente: órdenes de servicio del CRM.';
    case 'recorrido':
      return 'Asesorías del periodo que ya pasaron (sin canceladas ni liberadas); de ellas, a las que el cliente asistió; las que después tienen una orden emitida; las que además tienen un pago validado (sin contar el de la propia asesoría); y las que además tienen algo realizado. Cada paso cuenta desde el día de la asesoría hasta hoy. Fuente: citas, órdenes y pagos del CRM;';
  }
}

/** «12,5 %» o «—» sin base. Pura. */
export function textoPorcentaje(p: Proporcion): string {
  return p.porcentaje === null ? '—' : `${p.porcentaje.toLocaleString('es-CO', { maximumFractionDigits: 1 })} %`;
}

/** cumplen ÷ base en %, con un decimal; `null` sin base. Pura. */
export function proporcion(cumplen: number, base: number): Proporcion {
  return { cumplen, base, porcentaje: base > 0 ? Math.round((cumplen / base) * 1000) / 10 : null };
}

//*****************************************//
//****  Resumen semanal por correo (191) ****//
//*****************************************//

/** 1 = lunes … 7 = domingo. */
export const DIAS_SEMANA = [1, 2, 3, 4, 5, 6, 7] as const;
export type DiaSemana = (typeof DIAS_SEMANA)[number];

/** Días que cubren los indicadores de gestión en el correo semanal (hasta el día anterior al envío). */
export const DIAS_INDICADORES_CORREO = 90;

export interface ReporteSemanal {
  activo: boolean;
  dia: DiaSemana;
  /** Hora de Bogotá, 0 a 23. */
  hora: number;
  destinatarios: string[];
}

export interface ReporteSemanalVista extends ReporteSemanal {
  maximo: number;
  actualizadoPor: string | null;
  actualizadoEn: string | null;
  ultimoEnvio: string | null;
}

/** Con lo que nace: apagado, los lunes a las 7:00 a. m., sin correos. */
export const REPORTE_SEMANAL_POR_DEFECTO: ReporteSemanal = { activo: false, dia: 1, hora: 7, destinatarios: [] };

/** «Cuando… entonces…» en palabras. Pura. */
export function resumenReporteSemanal(r: ReporteSemanal, horaEnTexto: (h: number) => string): string {
  if (!r.activo) return 'Apagado: el resumen semanal no se envía.';
  const n = r.destinatarios.length;
  const a = n === 0 ? 'a nadie todavía (agrega al menos un correo)' : n === 1 ? 'a 1 correo' : `a ${n} correos`;
  return `Cada ${NOMBRE_DIA_SEMANA[r.dia]} a las ${horaEnTexto(r.hora)} sale el resumen de los 7 días anteriores ${a}.`;
}

/** Lo que se guarda desde la sección: el envío semanal y el plazo de deserción. */
export interface AjustesIndicadores {
  reporte: ReporteSemanal;
  diasDesercion: number;
}

export interface AjustesIndicadoresVista {
  reporte: ReporteSemanalVista;
  diasDesercion: number;
}
