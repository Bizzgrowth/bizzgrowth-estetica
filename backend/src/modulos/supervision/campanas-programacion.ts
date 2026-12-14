import { instanteEnZona } from '../../nucleo/zona';
import type { ProgramacionCampana } from '../../comun/contratos';
import { ANTICIPACION_MINIMA_PROGRAMACION_MINUTOS, DIAS_MAXIMOS_PROGRAMACION } from '../../comun/contratos';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { fueraDeVentana } from './envio-campanas';

/**
 * Envío programado de una campaña aprobada: leer el día y la hora que pide la persona (hora del negocio), comprobar
 * que caben, y decir en la lista en qué quedó. Puro: quien escribe en la base es `CasosCampanas`
 * (`programar`, `cancelarProgramacion`, `lanzarProgramadas`).
 */

/**
 * Lo más tarde que el trabajo pone en marcha una campaña programada. Pasado este margen (el CRM estuvo detenido, o
 * el envío apagado y se encendió después), no sale: una campaña a deshoras no es la que se aprobó para esa hora.
 */
export const MARGEN_PROGRAMADA_MS = 30 * 60_000;

/** Campañas programadas que el trabajo resuelve por vuelta, como mucho. */
export const PROGRAMADAS_POR_VUELTA = 10;

export const PREFIJO_NO_SALIO = 'No salió a la hora programada';
export const NO_SALIO_ATRASADA = `${PREFIJO_NO_SALIO}: a esa hora el envío de campañas no estaba funcionando (el CRM estaba detenido o el envío apagado). Prográmala de nuevo.`;
export const NO_SALIO_SIN_APROBAR = `${PREFIJO_NO_SALIO}: la campaña ya no estaba aprobada.`;
export const NO_SALIO_SIN_PENDIENTES = `${PREFIJO_NO_SALIO}: no quedaba nadie pendiente de envío.`;
export const NO_SALIO_SIN_PERSONA = `${PREFIJO_NO_SALIO}: la cuenta de quien la programó ya no existe. Que otra persona la programe.`;
export const NO_SALIO_YA_EN_MARCHA = `${PREFIJO_NO_SALIO}: ya se estaba enviando.`;

/** «No salió a la hora programada. <por qué>». */
export function noSalio(motivo: string): string {
  return `${PREFIJO_NO_SALIO}. ${motivo}`.slice(0, 400);
}

const FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * El momento de `{ fecha: 'AAAA-MM-DD', hora: 'HH:MM' }` en la zona horaria del negocio, o un error de
 * validación con lo que hay que corregir: formato, al menos `ANTICIPACION_MINIMA_PROGRAMACION_MINUTOS` desde ahora,
 * como mucho `DIAS_MAXIMOS_PROGRAMACION` días y, con la ventana legal, dentro del horario de envío.
 */
export function leerProgramacion(cuerpo: unknown, ahora: Date, ventanaLegal: boolean): Date {
  const origen = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const fecha = typeof origen.fecha === 'string' ? origen.fecha.trim() : '';
  const hora = typeof origen.hora === 'string' ? origen.hora.trim() : '';
  const detalles: { campo: string; mensaje: string }[] = [];
  const f = FECHA.exec(fecha);
  if (!f) detalles.push({ campo: 'fecha', mensaje: 'Elige el día.' });
  if (!HORA.test(hora)) detalles.push({ campo: 'hora', mensaje: 'Elige la hora (de 00:00 a 23:59).' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa el día y la hora.', detalles);

  const momento = instanteEnZona(fecha, hora);
  // «» no es un día: `Date` lo correría al 2 de marzo.
  const [, anio, mes, dia] = f!;
  const comprobado = new Date(Date.UTC(Number(anio), Number(mes) - 1, Number(dia)));
  if (Number.isNaN(momento.getTime()) || comprobado.getUTCDate() !== Number(dia) || comprobado.getUTCMonth() !== Number(mes) - 1) {
    throw new ErrorValidacion('Revisa el día y la hora.', [{ campo: 'fecha', mensaje: 'Ese día no existe.' }]);
  }
  if (momento.getTime() < ahora.getTime() + ANTICIPACION_MINIMA_PROGRAMACION_MINUTOS * 60_000) {
    throw new ErrorValidacion('Revisa el día y la hora.', [
      { campo: 'hora', mensaje: `Elige una hora al menos ${ANTICIPACION_MINIMA_PROGRAMACION_MINUTOS} minutos después de ahora.` },
    ]);
  }
  if (momento.getTime() > ahora.getTime() + DIAS_MAXIMOS_PROGRAMACION * 24 * 60 * 60_000) {
    throw new ErrorValidacion('Revisa el día y la hora.', [
      { campo: 'fecha', mensaje: `Como mucho ${DIAS_MAXIMOS_PROGRAMACION} días desde hoy.` },
    ]);
  }
  if (ventanaLegal) {
    const fuera = fueraDeVentana(momento);
    if (fuera) throw new ErrorValidacion('Esa hora está fuera del horario de envío.', [{ campo: 'hora', mensaje: fuera }]);
  }
  return momento;
}

/** Las columnas de la 170 tal como las lee la lista. */
export interface FilaProgramacion {
  programada_para: Date | string | null;
  programada_por_nombre: string | null;
  programacion_resuelta_en: Date | string | null;
  programacion_motivo: string | null;
}

/**
 * En qué quedó la programación, para la lista. Una que ya pasó su hora y el trabajo no tomó: si el envío está
 * apagado en este proceso, no va a salir (lo dice con `motivoApagado`); si pasó el margen, tampoco. Si no, sigue
 * «programada» (el trabajo la toma en su próxima vuelta).
 */
export function vistaProgramacion(fila: FilaProgramacion, ahora: Date, motivoApagado: string | null): ProgramacionCampana | null {
  if (!fila.programada_para) return null;
  const para = new Date(fila.programada_para);
  const base = { para: para.toISOString(), por: fila.programada_por_nombre };
  if (fila.programacion_resuelta_en) {
    return fila.programacion_motivo
      ? { ...base, estado: 'no_salio', motivo: fila.programacion_motivo }
      : { ...base, estado: 'en_marcha', motivo: null };
  }
  if (para.getTime() <= ahora.getTime()) {
    if (motivoApagado) return { ...base, estado: 'no_salio', motivo: noSalio(motivoApagado) };
    if (ahora.getTime() - para.getTime() > MARGEN_PROGRAMADA_MS) return { ...base, estado: 'no_salio', motivo: NO_SALIO_ATRASADA };
  }
  return { ...base, estado: 'programada', motivo: null };
}
