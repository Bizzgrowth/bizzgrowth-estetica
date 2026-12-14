import {
  ESTADOS_CITA,
  NIVELES_PANEL,
  type CargaAsesoraPanel,
  type CitaVista,
  type EstadoCita,
  type FilaPanelLeads,
  type NivelLead,
  type PanelLeadsVista,
  type UsuarioVista,
} from '@bizzgrowth-crm/contratos';
import { ETIQUETA_ESTADO_CITA } from '../../../core/shared/utilidades/formato';

/**
 * Cuentas de los bloques del Dashboard que no salen de `GET /api/panel/metricas`
 * (temperatura, lo más urgente, carga por asesora y agenda de hoy). Las cifras
 * de arriba salen solo de esa ruta: aquí no se recalculan. Solo agrupan y ordenan lo que ya devolvió la API: aquí no se estima ni
 * se completa ningún número. Las de las cifras y gráficas están en `metricas.ts`.
 */

/** Tono de una barra o de un badge. Son los mismos estados de `badge-estado`. */
export type Tono = 'exito' | 'aviso' | 'error' | 'info' | 'neutro';

/** Un tramo de una barra o una fila de un gráfico de barras. */
export interface Tramo {
  clave: string;
  etiqueta: string;
  total: number;
  tono: Tono;
  /** Ancho de la barra, de 0 a 100. Es proporción, no un dato que se muestre. */
  ancho: number;
}

/** Ancho proporcional, sin dividir por cero. */
export function proporcion(valor: number, referencia: number): number {
  if (referencia <= 0 || valor <= 0) return 0;
  return Math.min(100, (valor / referencia) * 100);
}

//*********************************//
//**** LEADS (scoring/panel-leads) ****//
//*********************************//

export const ROTULO_NIVEL: Readonly<Record<NivelLead, string>> = {
  caliente: 'Caliente',
  tibio: 'Tibio',
  frio: 'Frío',
};

export const TONO_NIVEL: Readonly<Record<NivelLead, Tono>> = {
  caliente: 'error',
  tibio: 'aviso',
  frio: 'info',
};

/** Leads por temperatura, en el orden del pipeline. El ancho es sobre la temperatura con más leads. */
export function tramosTemperatura(panel: PanelLeadsVista): Tramo[] {
  const porNivel = new Map(panel.porTemperatura.map(fila => [fila.nivel, fila.total]));
  const maximo = Math.max(0, ...panel.porTemperatura.map(fila => fila.total));
  return NIVELES_PANEL.map(nivel => {
    const total = porNivel.get(nivel) ?? 0;
    return { clave: nivel, etiqueta: ROTULO_NIVEL[nivel], total, tono: TONO_NIVEL[nivel], ancho: proporcion(total, maximo) };
  });
}

/**
 * Los leads que piden atención ya: SLA vencido o por vencer. La API los
 * entrega ordenados (lo vencido primero y, a igualdad, lo caliente y lo más
 * antiguo), así que basta con cortar.
 */
export function leadsUrgentes(panel: PanelLeadsVista, cuantos = 5): FilaPanelLeads[] {
  return panel.items.filter(fila => fila.grupo !== 'a_tiempo').slice(0, cuantos);
}

/**
 * Cuántos leads piden atención ya (vencidos + por vencer), para el texto del bloque. Sale de la matriz y no de `items`:
 * el Dashboard pide solo las primeras filas (`?limite=`), con los conteos de todas.
 */
export function totalUrgentes(panel: PanelLeadsVista): number {
  return Object.values(panel.matriz).reduce((suma, celda) => suma + celda.vencido + celda.por_vencer, 0);
}

export interface FilaCarga {
  clave: string;
  nombre: string;
  sinAsignar: boolean;
  total: number;
  vencidos: number;
  porVencer: number;
  calientes: number;
  ancho: number;
}

/** Carga por asesora: primero quien tiene más vencidos y, a igualdad, más leads. */
export function filasCarga(carga: readonly CargaAsesoraPanel[]): FilaCarga[] {
  const maximo = Math.max(0, ...carga.map(fila => fila.total));
  return carga
    .map(fila => ({
      clave: fila.asesora?.id ?? 'sin-asignar',
      nombre: fila.asesora?.nombre ?? 'Sin asignar',
      sinAsignar: fila.asesora === null,
      total: fila.total,
      vencidos: fila.vencidos,
      porVencer: fila.porVencer,
      calientes: fila.calientes,
      ancho: proporcion(fila.total, maximo),
    }))
    .sort((a, b) => b.vencidos - a.vencidos || b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'));
}

//*********************************//
//**** AGENDA (agenda/citas)     ****//
//*********************************//

/** Las citas del día por hora de inicio. */
export function citasOrdenadas(citas: readonly CitaVista[]): CitaVista[] {
  return [...citas].sort((a, b) => a.inicio.localeCompare(b.inicio));
}

export interface ConteoEstadoCita {
  estado: EstadoCita;
  etiqueta: string;
  total: number;
}

/** Cuántas citas hay en cada estado, en el orden de la máquina de estados y sin los estados vacíos. */
export function citasPorEstado(citas: readonly CitaVista[]): ConteoEstadoCita[] {
  return ESTADOS_CITA.map(estado => ({
    estado,
    etiqueta: ETIQUETA_ESTADO_CITA[estado] ?? estado,
    total: citas.filter(cita => cita.estado === estado).length,
  })).filter(conteo => conteo.total > 0);
}

//*********************************//
//**** SALUDO                    ****//
//*********************************//

const TRATAMIENTOS = new Set(['dr.', 'dra.', 'dr', 'dra', 'sr.', 'sra.', 'lic.']);

/**
 * Cómo saludar: el nombre corto del perfil si lo hay; si no, el primer nombre
 * sin el tratamiento («Hola, Ana», no «Hola, Sra.»). Misma regla que la
 * bienvenida del panel.
 */
export function nombreDePila(usuario: Pick<UsuarioVista, 'nombreCompleto' | 'nombreCorto'> | null): string {
  const corto = usuario?.nombreCorto?.trim();
  if (corto) return corto;
  const partes = (usuario?.nombreCompleto ?? '').trim().split(/\s+/).filter(Boolean);
  return partes.find(parte => !TRATAMIENTOS.has(parte.toLowerCase())) ?? '';
}
