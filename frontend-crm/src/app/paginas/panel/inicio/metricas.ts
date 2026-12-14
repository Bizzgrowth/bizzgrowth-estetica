import {
  COLOR_CANAL_DASHBOARD,
  NOMBRE_ETAPA_EMBUDO_DASHBOARD,
  type Canal,
  type EtapaEmbudoDashboard,
  type EtapaEmbudoDashboardVista,
  type MetricasDashboard,
} from '@bizzgrowth-crm/contratos';
import type { NombreIcono } from '../../../core/shared/components/icono/icono.component';
import { ETIQUETA_CANAL, ETIQUETA_TIEMPO_RESPUESTA } from '../../../core/shared/utilidades/formato';

/**
 * Cuentas y textos de las cifras y gráficas del Dashboard
 * (`GET /api/panel/metricas`, contrato `contratos/src/metricas-dashboard.ts`).
 *
 * Solo dan forma a lo que devolvió la API: aquí no se estima ni se completa
 * ningún número. Viven aparte de los componentes para probarlas sin canvas.
 */

/** De qué momento habla una tarjeta: los últimos N días del periodo elegido o el estado de ahora. */
export type Momento = number | 'ahora';

/** «Últimos 14 días» o «Ahora». */
export function textoMomento(momento: Momento): string {
  return momento === 'ahora' ? 'Ahora' : `Últimos ${momento} días`;
}

/** Qué parte del total es un valor, en % entero («75 %»). Sin dividir por cero. */
export function participacion(valor: number, total: number): number {
  if (total <= 0 || valor <= 0) return 0;
  return Math.round((valor / total) * 100);
}

/** Número en español latinoamericano, con un decimal como mucho: «12.500», «1,8». */
export function numero(valor: number): string {
  return valor.toLocaleString('es-CO', { maximumFractionDigits: 1 });
}

/** «1 lead», «3 leads». */
export function conUnidad(cuantos: number, singular: string, plural: string): string {
  return `${numero(cuantos)} ${cuantos === 1 ? singular : plural}`;
}

//*********************************//
//**** FECHAS                    ****//
//*********************************//

/**
 * Las fechas del contrato ya son días del negocio (`AAAA-MM-DD`). Se leen a
 * mediodía UTC y se formatean en UTC para que ninguna zona horaria las mueva
 * de día.
 */
function mediodia(fecha: string): Date {
  return new Date(`${fecha}T12:00:00Z`);
}

/** Sin los puntos de las abreviaturas ni el «de»: «12 nov», no «12 de nov.». */
function limpiarFecha(texto: string): string {
  return texto.replace(/\./g, '').replace(/ de /g, ' ').trim();
}

/** «12 nov», para el eje de la gráfica. */
export function fechaCorta(fecha: string): string {
  return limpiarFecha(mediodia(fecha).toLocaleDateString('es-CO', { timeZone: 'UTC', day: 'numeric', month: 'short' }));
}

/** «jue, 12 nov», para la ayuda al pasar el mouse y la tabla del lector de pantalla. */
export function fechaConDia(fecha: string): string {
  return limpiarFecha(
    mediodia(fecha).toLocaleDateString('es-CO', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }),
  );
}

//*********************************//
//**** LEADS NUEVOS              ****//
//*********************************//

export type SentidoDiferencia = 'sube' | 'baja' | 'igual';

export interface DiferenciaPeriodo {
  sentido: SentidoDiferencia;
  /** «+4», «−3» o vacío si no cambió: el signo dice el sentido sin depender del color. */
  cifra: string;
  texto: string;
}

export const FLECHA_DIFERENCIA: Readonly<Record<SentidoDiferencia, string>> = {
  sube: '▲',
  baja: '▼',
  igual: '=',
};

/** Leads del periodo frente a los del periodo anterior de la misma longitud. */
export function diferenciaPeriodo(total: number, anterior: number, periodo: number): DiferenciaPeriodo {
  const resta = total - anterior;
  const comparado = `los ${periodo} días anteriores (${numero(anterior)})`;
  if (resta === 0) return { sentido: 'igual', cifra: '', texto: `Igual que ${comparado}` };
  if (resta > 0) return { sentido: 'sube', cifra: `+${numero(resta)}`, texto: `frente a ${comparado}` };
  return { sentido: 'baja', cifra: `−${numero(-resta)}`, texto: `frente a ${comparado}` };
}

//*********************************//
//**** CONVERSIÓN                ****//
//*********************************//

/** «3 de 24 leads ya son clientes». */
export function textoConversion(conversion: NonNullable<MetricasDashboard['conversion']>, periodo: number): string {
  if (conversion.leads === 0) return `No entró ningún lead en los últimos ${periodo} días.`;
  const verbo = conversion.clientes === 1 ? 'ya es cliente' : 'ya son clientes';
  return `${numero(conversion.clientes)} de ${conUnidad(conversion.leads, 'lead', 'leads')} ${verbo}`;
}

//*********************************//
//**** LEADS ACTIVOS POR CANAL   ****//
//*********************************//

export interface FilaCanalDona {
  canal: Canal;
  nombre: string;
  /** Color fijo del canal (contrato), no depende del orden. */
  color: string;
  cantidad: number;
  /** Parte del total, en % entero. */
  porcentaje: number;
}

/** Color de respaldo si la API trajera un canal que el contrato aún no nombra. */
const COLOR_CANAL_DESCONOCIDO = '#a7999e';

export function totalCanales(porCanal: readonly { cantidad: number }[]): number {
  return porCanal.reduce((suma, fila) => suma + fila.cantidad, 0);
}

/**
 * Los canales de la dona y su leyenda, de más a menos leads; a igualdad, en el
 * orden del contrato. El color va con el canal, así que reordenar no lo cambia.
 */
export function filasCanal(porCanal: readonly { canal: Canal; cantidad: number }[]): FilaCanalDona[] {
  const total = totalCanales(porCanal);
  return porCanal
    .map((fila, orden) => ({ fila, orden }))
    .sort((a, b) => b.fila.cantidad - a.fila.cantidad || a.orden - b.orden)
    .map(({ fila }) => ({
      canal: fila.canal,
      // El mismo nombre de canal que el resto del panel (un solo mapa).
      nombre: ETIQUETA_CANAL[fila.canal] ?? fila.canal,
      color: COLOR_CANAL_DASHBOARD[fila.canal] ?? COLOR_CANAL_DESCONOCIDO,
      cantidad: fila.cantidad,
      porcentaje: participacion(fila.cantidad, total),
    }));
}

/** `#RRGGBB` con transparencia, para atenuar los segmentos que no están activos. */
export function conAlfa(hex: string, alfa: number): string {
  const digitos = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!digitos) return hex;
  const canal = (desde: number) => parseInt(digitos.slice(desde, desde + 2), 16);
  return `rgba(${canal(0)}, ${canal(2)}, ${canal(4)}, ${alfa})`;
}

//*********************************//
//**** EMBUDO                    ****//
//*********************************//

export interface FilaEmbudo {
  etapa: EtapaEmbudoDashboard;
  nombre: string;
  cantidad: number;
  /** Cantidad de la etapa anterior; `null` en la primera. */
  anterior: number | null;
}

export function filasEmbudo(embudo: readonly EtapaEmbudoDashboardVista[]): FilaEmbudo[] {
  return embudo.map((etapa, indice) => ({
    etapa: etapa.etapa,
    nombre: NOMBRE_ETAPA_EMBUDO_DASHBOARD[etapa.etapa] ?? etapa.etapa,
    cantidad: etapa.cantidad,
    anterior: indice === 0 ? null : (embudo[indice - 1]?.cantidad ?? null),
  }));
}

/** La cohorte del periodo no tiene leads: el embudo saldría vacío. */
export function cohorteVacia(embudo: readonly EtapaEmbudoDashboardVista[]): boolean {
  return (embudo[0]?.cantidad ?? 0) === 0;
}

/** «Pasaron 18 de 24 (75 %)» respecto de la etapa anterior; la primera dice cuántos entraron. */
export function textoPasoEmbudo(fila: FilaEmbudo): string {
  if (fila.anterior === null) return `${conUnidad(fila.cantidad, 'lead entró', 'leads entraron')} en el periodo`;
  return `Pasaron ${numero(fila.cantidad)} de ${numero(fila.anterior)} (${participacion(fila.cantidad, fila.anterior)} %)`;
}

//*********************************//
//**** SLA                       ****//
//*********************************//

export type ClaveSla = 'vencidos' | 'porVencer' | 'aTiempo';
export type TonoSla = 'error' | 'aviso' | 'exito';

export interface TramoSla {
  clave: ClaveSla;
  etiqueta: string;
  tono: TonoSla;
  icono: NombreIcono;
  total: number;
  /** Parte del total, de 0 a 100: el largo del tramo en la barra. */
  proporcion: number;
}

/** Orden, rótulo, color e ícono de cada estado: el color nunca va solo. Los rótulos son los de Leads (un solo mapa). */
const ESTADOS_SLA: readonly Pick<TramoSla, 'clave' | 'etiqueta' | 'tono' | 'icono'>[] = [
  { clave: 'vencidos', etiqueta: ETIQUETA_TIEMPO_RESPUESTA.vencido, tono: 'error', icono: 'alerta' },
  { clave: 'porVencer', etiqueta: ETIQUETA_TIEMPO_RESPUESTA.por_vencer, tono: 'aviso', icono: 'reloj' },
  { clave: 'aTiempo', etiqueta: ETIQUETA_TIEMPO_RESPUESTA.a_tiempo, tono: 'exito', icono: 'exito' },
];

export function totalSla(sla: Readonly<Record<ClaveSla, number>>): number {
  return sla.vencidos + sla.porVencer + sla.aTiempo;
}

export function tramosSla(sla: Readonly<Record<ClaveSla, number>>): TramoSla[] {
  const total = totalSla(sla);
  return ESTADOS_SLA.map(estado => ({
    ...estado,
    total: sla[estado.clave],
    proporcion: total > 0 ? (sla[estado.clave] / total) * 100 : 0,
  }));
}
