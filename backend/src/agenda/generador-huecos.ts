import type { HuecoVista } from '../comun/contratos';
import { CalendarioZona } from './calendario';
import { antesDeLlenarDesde, filtrarLlenarDesde } from './llenar-desde';

export interface Franja {
  diaSemana: number;
  horaInicio: string;
  horaFin: string;
}

export interface Ocupacion {
  inicio: Date;
  fin: Date;
}

export class GeneradorHuecos {
  constructor(private readonly calendario: CalendarioZona) {}

  generar(entrada: {
    desde: string;
    hasta: string;
    franjas: Franja[];
    ocupadas: Ocupacion[];
    duracionMinutos: number;
    /** «Llenar el día desde» del profesional (`HH:MM`), o `null`: los huecos de antes solo cuando ese día se llena. */
    llenarDesde: string | null;
  }): HuecoVista[] {
    const huecos: (HuecoVista & { dia: string; minuto: number })[] = [];
    let cursor = this.partesDia(entrada.desde);
    const limite = this.partesDia(entrada.hasta);
    while (this.compararDia(cursor, limite) <= 0) {
      const fecha = this.calendario.armar(cursor.anio, cursor.mes, cursor.dia, 12, 0);
      const diaSemana = this.calendario.partes(fecha).diaSemana;
      for (const franja of entrada.franjas.filter((item) => item.diaSemana === diaSemana)) {
        let minuto = this.minutos(franja.horaInicio);
        const fin = this.minutos(franja.horaFin);
        while (minuto + entrada.duracionMinutos <= fin) {
          const inicio = this.calendario.armar(cursor.anio, cursor.mes, cursor.dia, Math.floor(minuto / 60), minuto % 60);
          const cierre = new Date(inicio.getTime() + entrada.duracionMinutos * 60_000);
          const ocupa = entrada.ocupadas.some((cita) => inicio < cita.fin && cierre > cita.inicio);
          if (!ocupa) {
            huecos.push({
              inicio: inicio.toISOString(),
              fin: cierre.toISOString(),
              desborde: antesDeLlenarDesde(entrada.llenarDesde, minuto),
              dia: `${cursor.anio}-${cursor.mes}-${cursor.dia}`,
              minuto,
            });
          }
          minuto += entrada.duracionMinutos;
        }
      }
      cursor = this.calendario.sumarDias(cursor.anio, cursor.mes, cursor.dia, 1);
    }
    return filtrarLlenarDesde(huecos, entrada.llenarDesde, (h) => h.dia, (h) => h.minuto).map(({ inicio, fin, desborde }) => ({ inicio, fin, desborde }));
  }

  private partesDia(dia: string): { anio: number; mes: number; dia: number } {
    const [anio, mes, diaMes] = dia.split('-').map(Number);
    return { anio: anio ?? 1970, mes: mes ?? 1, dia: diaMes ?? 1 };
  }

  private compararDia(a: { anio: number; mes: number; dia: number }, b: { anio: number; mes: number; dia: number }): number {
    return a.anio - b.anio || a.mes - b.mes || a.dia - b.dia;
  }

  private minutos(hora: string): number {
    const [horas, mins] = hora.split(':').map(Number);
    return (horas ?? 0) * 60 + (mins ?? 0);
  }
}
