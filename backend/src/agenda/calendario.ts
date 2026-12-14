export interface PartesFecha {
  anio: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  diaSemana: number;
}

export class CalendarioZona {
  constructor(private readonly zona: string) {}

  partes(fecha: Date): PartesFecha {
    const formato = new Intl.DateTimeFormat('en-US', {
      timeZone: this.zona,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    const mapa = new Map(formato.formatToParts(fecha).map((parte) => [parte.type, parte.value]));
    const semana: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const hora = Number(mapa.get('hour'));
    return {
      anio: Number(mapa.get('year')),
      mes: Number(mapa.get('month')),
      dia: Number(mapa.get('day')),
      hora: hora === 24 ? 0 : hora,
      minuto: Number(mapa.get('minute')),
      diaSemana: semana[mapa.get('weekday') ?? 'Sun'] ?? 0,
    };
  }

  armar(anio: number, mes: number, dia: number, hora: number, minuto: number): Date {
    const utc = Date.UTC(anio, mes - 1, dia, hora, minuto);
    const visto = this.partes(new Date(utc));
    const comoUtc = Date.UTC(visto.anio, visto.mes - 1, visto.dia, visto.hora, visto.minuto);
    return new Date(utc - (comoUtc - utc));
  }

  sumarDias(anio: number, mes: number, dia: number, dias: number): { anio: number; mes: number; dia: number } {
    const fecha = new Date(Date.UTC(anio, mes - 1, dia + dias));
    return { anio: fecha.getUTCFullYear(), mes: fecha.getUTCMonth() + 1, dia: fecha.getUTCDate() };
  }
}
