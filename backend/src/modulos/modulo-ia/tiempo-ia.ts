import { diaEnZona, instanteEnZona } from '../../nucleo/zona';
import { FESTIVOS_NACIONALES } from '../protocolos/motor-protocolos';

/**
 * Fechas del módulo IA en la zona horaria del negocio. Los festivos nacionales salen
 * de `FESTIVOS_NACIONALES`, la única lista del CRM (042): aquí no se escribe ninguna fecha.
 */

/** AAAA-MM-DD de hoy (o del instante dado) en la zona del negocio. */
export function hoyBogota(ahora: Date = new Date()): string {
  return diaEnZona(ahora);
}

function siguienteDia(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function esDomingo(fecha: string): boolean {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay() === 0;
}

/** El último festivo que conoce la lista nacional. */
export function festivosConocidosHasta(festivos: ReadonlySet<string> = FESTIVOS_NACIONALES): string | null {
  return [...festivos].sort().at(-1) ?? null;
}

/** Festivos nacionales de `desde` a `desde + dias` (inclusive), ordenados. */
export function festivosNacionalesEntre(desde: string, dias: number, festivos: ReadonlySet<string> = FESTIVOS_NACIONALES): string[] {
  const hasta = new Date(`${desde}T12:00:00Z`);
  hasta.setUTCDate(hasta.getUTCDate() + dias);
  const limite = hasta.toISOString().slice(0, 10);
  return [...festivos].filter(f => f >= desde && f <= limite).sort();
}

/**
 * El vencimiento de una solicitud de datos: `dias` días hábiles después de `recibida` (sin domingos ni festivos
 * nacionales ni los del negocio), al final de ese día en la zona del negocio. El plazo lo fija el negocio; aquí no hay ninguno.
 * Más allá del último festivo conocido se cuentan los días igual (puede haber un festivo que la lista aún no tiene).
 */
export function venceEnDiasHabiles(recibida: Date, dias: number, festivosNegocio: ReadonlySet<string> = new Set(), festivos: ReadonlySet<string> = FESTIVOS_NACIONALES): Date {
  let fecha = hoyBogota(recibida);
  let contados = 0;
  while (contados < dias) {
    fecha = siguienteDia(fecha);
    if (!esDomingo(fecha) && !festivos.has(fecha) && !festivosNegocio.has(fecha)) contados += 1;
  }
  return instanteEnZona(fecha, '23:59:59.999');
}
