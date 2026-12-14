import { NOMBRE_LINEA_RENDIMIENTO_IA, type RendimientoIaVista } from '@bizzgrowth-crm/contratos';

/** Lo puro de «Rendimiento de la IA»: el CSV y el formato de las cifras. */

/** Una celda del CSV: entre comillas y sin que una hoja de cálculo la tome por fórmula. */
export function celda(valor: string | number | null | undefined): string {
  if (valor === null || valor === undefined) return '""';
  const texto = String(valor).replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""');
  return `"${texto}"`;
}

/** Un número con coma decimal, o el guion largo si no hay dato (nunca un cero inventado). */
export function numero(valor: number | null | undefined, sufijo = ''): string {
  if (valor === null || valor === undefined) return '—';
  return `${String(valor).replace('.', ',')}${sufijo}`;
}

type Fila = (string | number | null)[];

/** El archivo CSV (separado por punto y coma, con BOM, para que Excel lo abra bien en español). */
export function csvRendimiento(v: RendimientoIaVista): string {
  const bloques: Fila[][] = [
    [['Rendimiento de la IA', `${v.desde} a ${v.hasta}`, NOMBRE_LINEA_RENDIMIENTO_IA[v.linea]], []],
    [
      ['Resumen'],
      ['Conversaciones nuevas', v.resumen.conversaciones],
      ['Atendidas solo por la IA', numero(v.resumen.soloIa)],
      ['% atendido solo por la IA', numero(v.resumen.porcentajeSoloIa)],
      ['Con asesoría agendada', v.resumen.asesoriaAgendada],
      ['% con asesoría agendada', numero(v.resumen.porcentajeAgendada)],
      ['Asesoría agendada: la IA sola', v.resumen.agendadaIaSola],
      ['Asesoría agendada: la IA con una persona', v.resumen.agendadaIaConPersona],
      ['Asesoría agendada: una persona', v.resumen.agendadaPersona],
      ['Pasaron al equipo', v.resumen.traspasadas],
      ['Con las 72 horas sin cumplirse', v.resumen.ventanaAbierta],
      ['Con los 7 días sin cumplirse', v.resumen.ventanaAsesoriaAbierta],
      ['Sin respuesta pasado el tiempo de espera', v.resumen.sinRespuestaAun],
      ['Conversaciones nuevas en líneas sin IA (aparte)', v.resumen.conversacionesSinIa],
      [],
    ],
    [['Por día', 'Conversaciones', 'Solo IA', '%', 'Asesoría agendada'], ...v.porDia.map((p): Fila => [p.clave, p.conversaciones, numero(p.soloIa), numero(p.porcentaje), p.asesoriaAgendada]), []],
    [
      ['Por semana (lunes)', 'Conversaciones', 'Solo IA', '%', 'Con 72 horas sin cumplirse', 'Asesoría agendada'],
      ...v.porSemana.map((p): Fila => [p.clave, p.conversaciones, numero(p.soloIa), numero(p.porcentaje), p.ventanaAbierta, p.asesoriaAgendada]),
      [],
    ],
    [
      ['Por línea', 'Con IA', 'Conversaciones', 'Solo IA', '%', 'Asesoría agendada'],
      ...v.porLinea.map((p): Fila => [p.nombre, p.conIa ? 'Sí' : 'No', p.conversaciones, numero(p.soloIa), numero(p.porcentaje), p.asesoriaAgendada]),
      [],
    ],
    [['Motivo del traspaso', 'Cantidad', '%'], ...v.motivos.map((m): Fila => [m.etiqueta, m.cantidad, numero(m.porcentaje)]), []],
    [
      ['Quién', 'Vinculada al CRM', 'Conversaciones atendidas', 'Primera respuesta (min)', 'Respuestas fuera de horario', 'Asesorías agendadas', 'Conversión a asesoría (%)', 'Conversaciones recuperadas'],
      ...v.filas.map(
        (f): Fila => [f.nombre, f.vinculada ? 'Sí' : 'No', f.conversaciones, numero(f.primeraRespuestaMin), numero(f.fueraDeHorario), f.asesoriasAgendadas, numero(f.conversionPorcentaje), f.recuperadas],
      ),
      [],
    ],
    [['Qué mide cada indicador'], ...v.indicadores.map((i): Fila => [i.nombre, i.ayuda]), ...v.notas.map((n): Fila => ['Nota', n])],
  ];
  const lineas = bloques.flat().map(fila => fila.map(celda).join(';'));
  return '﻿' + lineas.join('\r\n');
}
