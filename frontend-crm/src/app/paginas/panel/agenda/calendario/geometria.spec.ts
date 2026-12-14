import type { CalendarioAgenda, CitaCalendario, ProfesionalCalendario } from '@bizzgrowth-crm/contratos';
import {
  PX_POR_HORA,
  ajustarAIntervalo,
  columnasDia,
  columnasSemana,
  horaCortaNegocio,
  isoEn,
  lineaAhora,
  lunesDe,
  minutosEnRejilla,
  posicion,
  rangoSemana,
  textoPeriodoSemana,
  zonasNoDisponibles,
  type HorarioRejilla,
} from './geometria';

/**
 * Geometría del calendario: todo en hora del negocio (UTC−5) y en px de
 * `PX_POR_HORA`. Las fechas de prueba son de la semana del lunes 7 de
 * diciembre de 2026; el martes 8 es festivo.
 */

const HORARIO: HorarioRejilla = { inicio: '07:00', fin: '18:00' };
const LUNES = '2026-12-07';
const MARTES = '2026-12-08';
const MIERCOLES = '2026-12-09';

function cita(parcial: Partial<CitaCalendario>): CitaCalendario {
  return {
    id: 'c1',
    profesionalId: 'e1',
    clienteId: 'p1',
    clienteNombre: 'Cliente Demo',
    tipo: 'asesoria',
    motivo: null,
    inicio: '2026-12-07T14:00:00.000Z',
    fin: '2026-12-07T14:30:00.000Z',
    estado: 'propuesta',
    llegadaEn: null,
    atencionCerradaEn: null,
    confirmadaVia: null,
    confirmoClienteEn: null,
    ...parcial,
  };
}

function profesional(parcial: Partial<ProfesionalCalendario> = {}): ProfesionalCalendario {
  return {
    id: 'e1',
    nombre: 'Profesional Demo',
    especialidades: ['consultoria'],
    foto: null,
    color: '#2c4b86',
    iniciales: 'DD',
    intervaloMinutos: 30,
    // Lunes y martes de 8:00 a 17:00.
    franjas: [
      { diaSemana: 1, horaInicio: '08:00', horaFin: '17:00' },
      { diaSemana: 2, horaInicio: '08:00', horaFin: '17:00' },
    ],
    // Almuerzo del lunes 7, de 12:00 a 13:00 del negocio (ya expandido por la API).
    bloqueos: [
      { id: 'b1', inicio: '2026-12-07T17:00:00.000Z', fin: '2026-12-07T18:00:00.000Z', tipo: 'almuerzo', motivo: null, origen: 'profesional' },
    ],
    citas: [
      cita({ id: 'c-lunes' }),
      cita({ id: 'c-martes', inicio: '2026-12-08T14:00:00.000Z', fin: '2026-12-08T15:00:00.000Z' }),
    ],
    ...parcial,
  };
}

const FESTIVO = {
  id: null,
  inicio: '2026-12-08T05:00:00.000Z',
  fin: '2026-12-09T05:00:00.000Z',
  tipo: 'festivo' as const,
  motivo: 'Festivo nacional',
  origen: 'festivo' as const,
};

function calendario(parcial: Partial<CalendarioAgenda> = {}): CalendarioAgenda {
  return {
    desde: LUNES,
    hasta: '2026-12-13',
    horario: HORARIO,
    profesionales: [profesional(), profesional({ id: 'e2', nombre: 'Profesional Oculta', citas: [] })],
    bloqueosNegocio: [FESTIVO],
    reservasIa: [],
    ...parcial,
  };
}

describe('Agenda · geometría del calendario', () => {
  it('ubica un bloque de 30 minutos y uno de 90 a partir de la primera hora', () => {
    // 9:00–9:30 del negocio: dos horas después de las 7:00.
    expect(posicion('2026-12-07T14:00:00Z', '2026-12-07T14:30:00Z', LUNES, HORARIO)).toEqual({ top: 2 * PX_POR_HORA, alto: PX_POR_HORA / 2 });
    // 10:00–11:30.
    expect(posicion('2026-12-07T15:00:00Z', '2026-12-07T16:30:00Z', LUNES, HORARIO)).toEqual({ top: 3 * PX_POR_HORA, alto: 1.5 * PX_POR_HORA });
  });

  it('recorta a la rejilla lo que empieza antes de la primera hora', () => {
    // 6:30–7:30: solo se ve la media hora de dentro.
    expect(posicion('2026-12-07T11:30:00Z', '2026-12-07T12:30:00Z', LUNES, HORARIO)).toEqual({ top: 0, alto: PX_POR_HORA / 2 });
  });

  it('ajusta al inicio del intervalo de la casilla en que cae', () => {
    expect(ajustarAIntervalo(587, 30)).toBe(570); // 9:47 → 9:30
    expect(ajustarAIntervalo(619, 20)).toBe(600); // 10:19 → 10:00
    expect(ajustarAIntervalo(600, 20)).toBe(600);
    expect(ajustarAIntervalo(587, 0)).toBe(587);
  });

  it('escribe la hora corta en hora del negocio, sin cero delante en la hora', () => {
    expect(horaCortaNegocio('2026-12-07T14:05:00Z')).toBe('9:05');
    expect(horaCortaNegocio('2026-12-07T23:30:00Z')).toBe('18:30');
    // Medianoche UTC del 8 sigue siendo las 7 p. m. del 7 en hora del negocio.
    expect(horaCortaNegocio('2026-12-08T00:00:00Z')).toBe('19:00');
  });

  it('pasa de px a minutos sin salirse de la rejilla y de minutos a instante', () => {
    expect(minutosEnRejilla(2 * PX_POR_HORA, HORARIO)).toBe(9 * 60);
    expect(minutosEnRejilla(-20, HORARIO)).toBe(7 * 60);
    expect(minutosEnRejilla(5000, HORARIO)).toBe(18 * 60);
    expect(isoEn(LUNES, 9 * 60)).toBe('2026-12-07T14:00:00.000Z');
  });

  it('marca fuera de horario y el almuerzo, con su motivo en español', () => {
    const zonas = zonasNoDisponibles(profesional(), LUNES, HORARIO, []);
    expect(zonas.map(z => [z.tipo, z.top, z.alto, z.motivo])).toEqual([
      ['fuera_de_horario', 0, PX_POR_HORA, 'Fuera de horario'],
      ['almuerzo', 5 * PX_POR_HORA, PX_POR_HORA, 'Almuerzo'],
      ['fuera_de_horario', 10 * PX_POR_HORA, PX_POR_HORA, 'Fuera de horario'],
    ]);
  });

  it('el festivo cubre todo el día y el almuerzo del lunes no se repite el martes', () => {
    const zonas = zonasNoDisponibles(profesional(), MARTES, HORARIO, [FESTIVO]);
    const festivo = zonas.find(z => z.tipo === 'festivo');
    // Se pinta para informar; ninguna zona impide agendar (eso lo decide la rejilla con las citas).
    expect(festivo).toEqual({ top: 0, alto: 11 * PX_POR_HORA, motivo: 'Festivo nacional', tipo: 'festivo' });
    expect(zonas.some(z => z.tipo === 'almuerzo')).toBeFalse();
  });

  it('un día en que no atiende queda entero fuera de horario', () => {
    const zonas = zonasNoDisponibles(profesional(), MIERCOLES, HORARIO, []);
    expect(zonas).toEqual([{ top: 0, alto: 11 * PX_POR_HORA, motivo: 'No atiende este día', tipo: 'fuera_de_horario' }]);
  });

  it('arma una columna por profesional visible, sin la de la IA si ese día no apartó nada', () => {
    const columnas = columnasDia(calendario(), LUNES, new Set(['e1']), LUNES);
    expect(columnas.length).toBe(1);
    const [columna] = columnas;
    expect(columna?.profesionalId).toBe('e1');
    expect(columna?.cabecera.tipo).toBe('profesional');
    expect(columna?.cabecera.subtitulo).toBe('Consultoría');
    expect(columna?.cabecera.conteo).toBe(1);
    expect(columna?.cabecera.esHoy).toBeTrue();
    expect(columna?.citas.map(c => c.id)).toEqual(['c-lunes']);
    expect(columna?.agendable).toBeTrue();
    expect(columna?.zonas.length).toBe(3);
  });

  it('añade al final la columna «Agenda IA», de solo lectura, si ese día hay reservas de la IA', () => {
    const cal = calendario({
      reservasIa: [
        { id: 'r1', inicio: '2026-12-07T16:00:00.000Z', fin: '2026-12-07T17:00:00.000Z', estado: 'apartada' },
        { id: 'r2', inicio: '2026-12-10T16:00:00.000Z', fin: '2026-12-10T17:00:00.000Z', estado: 'confirmada' },
      ],
    });
    const columnas = columnasDia(cal, LUNES, new Set(['e1', 'e2']), MARTES);
    expect(columnas.map(c => c.cabecera.tipo)).toEqual(['profesional', 'profesional', 'ia']);
    const ia = columnas[2];
    expect(ia?.cabecera.titulo).toBe('Agenda de la IA');
    expect(ia?.agendable).toBeFalse();
    expect(ia?.profesionalId).toBeNull();
    expect(ia?.reservasIa.map(r => r.id)).toEqual(['r1']);
    expect(ia?.cabecera.conteo).toBe(1);
    expect(columnas[0]?.cabecera.esHoy).toBeFalse();
  });

  it('la semana trae solo los días en que atiende el profesional', () => {
    const columnas = columnasSemana(calendario(), 'e1', LUNES, LUNES);
    expect(columnas.map(c => [c.fecha, c.cabecera.titulo, c.cabecera.numeroDia, c.cabecera.tipo])).toEqual([
      [LUNES, 'Lunes', 7, 'dia'],
      [MARTES, 'Martes', 8, 'dia'],
    ]);
    expect(columnasSemana(calendario(), 'no-existe', LUNES)).toEqual([]);
  });

  it('el lunes de la semana: desde el domingo, el propio lunes y cruzando de mes', () => {
    expect(lunesDe('2026-12-13')).toBe(LUNES); // domingo → lunes anterior
    expect(lunesDe(LUNES)).toBe(LUNES);
    expect(lunesDe('2026-12-02')).toBe('2026-11-30'); // miércoles 2 de diciembre → lunes 30 de noviembre
  });

  it('el rango de la semana va de lunes a domingo', () => {
    expect(rangoSemana('2026-11-18')).toEqual({ desde: '2026-11-16', hasta: '2026-11-22' });
    expect(rangoSemana('2026-12-02')).toEqual({ desde: '2026-11-30', hasta: '2026-12-06' });
  });

  it('escribe el periodo de la semana en el mismo mes, cruzando de mes y cruzando de año', () => {
    // Termina en el último día con columna (sábado) si se lo pasan.
    expect(textoPeriodoSemana('2026-11-16', '2026-11-22', '2026-11-21')).toBe('16 – 21 de noviembre');
    expect(textoPeriodoSemana('2026-11-16', '2026-11-22')).toBe('16 – 22 de noviembre');
    expect(textoPeriodoSemana('2026-11-30', '2026-12-06', '2026-12-05')).toBe('30 de noviembre – 5 de diciembre');
    expect(textoPeriodoSemana('2026-12-28', '2027-01-03', '2027-01-02')).toBe('28 de diciembre de 2026 – 2 de enero de 2027');
  });

  it('la semana de lunes a sábado: una columna por día que atiende, con nombre, número, conteo, hoy y sus zonas', () => {
    const lunesASabado = [1, 2, 3, 4, 5, 6].map(diaSemana => ({ diaSemana, horaInicio: '08:00', horaFin: '17:00' }));
    const cal = calendario({ profesionales: [profesional({ franjas: lunesASabado })] });
    const columnas = columnasSemana(cal, 'e1', LUNES, MIERCOLES);
    expect(columnas.map(c => c.cabecera.titulo)).toEqual(['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']);
    expect(columnas.map(c => c.cabecera.numeroDia)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(columnas.map(c => c.cabecera.conteo)).toEqual([1, 1, 0, 0, 0, 0]);
    expect(columnas.map(c => c.cabecera.esHoy)).toEqual([false, false, true, false, false, false]);
    // Cada día con sus zonas: el lunes trae el almuerzo; el martes, el festivo.
    expect(columnas[0]?.zonas.some(z => z.tipo === 'almuerzo')).toBeTrue();
    expect(columnas[1]?.zonas.some(z => z.tipo === 'festivo')).toBeTrue();
    expect(columnas[2]?.zonas.some(z => z.tipo === 'festivo' || z.tipo === 'almuerzo')).toBeFalse();
  });

  it('la línea de la hora actual sale solo ese día y dentro del horario', () => {
    // 10:30 del negocio: 3,5 horas después de las 7:00.
    expect(lineaAhora(new Date('2026-12-07T15:30:00Z'), LUNES, HORARIO)).toBe(3.5 * PX_POR_HORA);
    expect(lineaAhora(new Date('2026-12-07T15:30:00Z'), MARTES, HORARIO)).toBeNull();
    // 18:30 y 6:00 del negocio: fuera de la rejilla.
    expect(lineaAhora(new Date('2026-12-07T23:30:00Z'), LUNES, HORARIO)).toBeNull();
    expect(lineaAhora(new Date('2026-12-07T11:00:00Z'), LUNES, HORARIO)).toBeNull();
    // 10 p. m. del lunes en hora del negocio ya es martes en UTC: sigue siendo el lunes.
    expect(lineaAhora(new Date('2026-12-08T03:00:00Z'), MARTES, HORARIO)).toBeNull();
  });
});
