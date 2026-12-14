import { NOMBRE_FUENTE_AGENDADA, type AbonoCita, type AgendadasVista } from '@bizzgrowth-crm/contratos';
import { fechaNegocio, horaNegocio } from '../../../core/shared/utilidades/formato';
import { celda } from './rendimiento-ia';

/** Lo puro de «Agendadas hoy»: el CSV. */

type Fila = (string | number | null)[];

/**
 * El archivo CSV con lo que se ve (mismo rango y mismos filtros): punto y coma y BOM, para que Excel lo abra bien en
 * español, y a salvo de fórmulas. Solo los datos del reporte del contact center: sin teléfono, documento ni motivo.
 */
export function csvAgendadas(v: AgendadasVista, nombreAbono: (abono: AbonoCita) => string, filtros: { linea: string; quien: string }): string {
  const fecha = (iso: string | null) => (iso ? fechaNegocio(iso) : null);
  const hora = (iso: string | null) => (iso ? horaNegocio(iso) : null);
  const bloques: Fila[][] = [
    [
      ['Asesorías agendadas', v.desde === v.hasta ? v.desde : `${v.desde} a ${v.hasta}`],
      ['Línea', filtros.linea],
      ['Quién agendó', filtros.quien],
      ['Qué cuenta', v.definicion],
      [],
    ],
    [
      ['Agendadas', v.totales.agendadas],
      ['Por la IA', v.totales.porIa],
      ['Por el equipo', v.totales.porPersonas],
      ['Sin dato de quién', v.totales.sinDato],
      ['Con abono', v.totales.conAbono],
      ['Abonado (pesos)', v.totales.abonadoCop],
      [],
    ],
    [
      [
        'Agendada el día',
        'Agendada a la hora',
        'Cliente',
        'Quién agendó',
        'Confirmó la reserva',
        'Fecha de la cita',
        'Hora de la cita',
        'Profesional',
        'Valor de la asesoría (pesos)',
        'Abono',
        'Abonado (pesos)',
        'Línea',
        'Registrado en',
      ],
      ...v.filas.map(
        (f): Fila => [
          fecha(f.agendadaEn),
          hora(f.agendadaEn),
          f.cliente,
          f.quien,
          f.confirmoNombre,
          fecha(f.citaInicio),
          hora(f.citaInicio),
          f.profesional,
          v.valorAsesoriaCop,
          f.abono ? nombreAbono(f.abono) : null,
          f.abono ? f.abonadoCop : null,
          f.lineaNombre,
          f.fuentes.map(x => NOMBRE_FUENTE_AGENDADA[x]).join(', '),
        ],
      ),
    ],
  ];
  return '﻿' + bloques.flat().map(fila => fila.map(celda).join(';')).join('\r\n');
}
