import { COLOR_CANAL_DASHBOARD } from '@bizzgrowth-crm/contratos';
import {
  cohorteVacia,
  conAlfa,
  conUnidad,
  diferenciaPeriodo,
  fechaConDia,
  fechaCorta,
  filasCanal,
  filasEmbudo,
  numero,
  participacion,
  textoConversion,
  textoMomento,
  textoPasoEmbudo,
  totalCanales,
  tramosSla,
} from './metricas';

/**
 * Cifras y gráficas del Dashboard (`GET /api/panel/metricas`): solo dan forma
 * a lo que trae la API, sin inventar ningún número.
 */
describe('Dashboard · métricas', () => {
  it('cada tarjeta dice si es del periodo o de ahora', () => {
    expect(textoMomento(14)).toBe('Últimos 14 días');
    expect(textoMomento(7)).toBe('Últimos 7 días');
    expect(textoMomento('ahora')).toBe('Ahora');
  });

  it('escribe las fechas cortas en español, sin mover el día del negocio', () => {
    expect(fechaCorta('2026-11-12')).toBe('12 nov');
    expect(fechaCorta('2026-11-01')).toBe('1 nov');
    expect(fechaConDia('2026-11-12')).toMatch(/^jue,? 12 nov$/);
  });

  it('la diferencia contra el periodo anterior lleva signo, no solo color', () => {
    expect(diferenciaPeriodo(12, 8, 14)).toEqual({
      sentido: 'sube',
      cifra: '+4',
      texto: 'frente a los 14 días anteriores (8)',
    });
    expect(diferenciaPeriodo(5, 8, 7)).toEqual({
      sentido: 'baja',
      cifra: '−3',
      texto: 'frente a los 7 días anteriores (8)',
    });
    expect(diferenciaPeriodo(3, 3, 30)).toEqual({ sentido: 'igual', cifra: '', texto: 'Igual que los 30 días anteriores (3)' });
  });

  it('escribe la conversión con los leads del periodo', () => {
    expect(textoConversion({ leads: 24, clientes: 3, porcentaje: 12.5 }, 14)).toBe('3 de 24 leads ya son clientes');
    expect(textoConversion({ leads: 1, clientes: 1, porcentaje: 100 }, 14)).toBe('1 de 1 lead ya es cliente');
    expect(textoConversion({ leads: 0, clientes: 0, porcentaje: 0 }, 7)).toBe('No entró ningún lead en los últimos 7 días.');
  });

  it('ordena los canales de más a menos con su color fijo y su parte del total', () => {
    const filas = filasCanal([
      { canal: 'local', cantidad: 1 },
      { canal: 'whatsapp', cantidad: 6 },
      { canal: 'instagram', cantidad: 3 },
      { canal: 'facebook', cantidad: 0 },
      { canal: 'referido', cantidad: 0 },
    ]);
    expect(filas.map(f => [f.nombre, f.cantidad, f.porcentaje])).toEqual([
      ['WhatsApp', 6, 60],
      ['Instagram', 3, 30],
      ['Panel', 1, 10],
      ['Facebook', 0, 0],
      ['Referido', 0, 0],
    ]);
    expect(filas[0]?.color).toBe(COLOR_CANAL_DASHBOARD.whatsapp);
    expect(totalCanales(filas)).toBe(10);
  });

  it('atenúa un color con transparencia', () => {
    expect(conAlfa('#2c4b86', 0.3)).toBe('rgba(44, 75, 134, 0.3)');
    expect(conAlfa('rojo', 0.3)).toBe('rojo');
  });

  it('el embudo dice cuántos pasaron respecto de la etapa anterior', () => {
    const filas = filasEmbudo([
      { etapa: 'nuevos', cantidad: 24 },
      { etapa: 'contactados', cantidad: 18 },
      { etapa: 'asesoria_agendada', cantidad: 6 },
      { etapa: 'asistieron', cantidad: 0 },
      { etapa: 'clientes', cantidad: 0 },
    ]);
    expect(filas.map(f => f.nombre)).toEqual(['Leads nuevos', 'Contactados', 'Asesoría agendada', 'Asistieron', 'Clientes']);
    expect(textoPasoEmbudo(filas[0]!)).toBe('24 leads entraron en el periodo');
    expect(textoPasoEmbudo(filas[1]!)).toBe('Pasaron 18 de 24 (75 %)');
    expect(textoPasoEmbudo(filas[2]!)).toBe('Pasaron 6 de 18 (33 %)');
    // Sin nadie en la etapa anterior no se divide por cero.
    expect(textoPasoEmbudo(filas[4]!)).toBe('Pasaron 0 de 0 (0 %)');
    expect(cohorteVacia([])).toBeTrue();
    expect(cohorteVacia([{ etapa: 'nuevos', cantidad: 0 }])).toBeTrue();
    expect(cohorteVacia([{ etapa: 'nuevos', cantidad: 2 }])).toBeFalse();
  });

  it('parte el SLA en vencidos, por vencer y a tiempo, cada uno con su ícono', () => {
    const tramos = tramosSla({ vencidos: 2, porVencer: 1, aTiempo: 7 });
    expect(tramos.map(t => [t.etiqueta, t.total, t.tono, t.icono])).toEqual([
      ['Fuera de plazo', 2, 'error', 'alerta'],
      ['Por vencer', 1, 'aviso', 'reloj'],
      ['A tiempo', 7, 'exito', 'exito'],
    ]);
    expect(tramos.map(t => t.proporcion)).toEqual([20, 10, 70]);
    expect(tramosSla({ vencidos: 0, porVencer: 0, aTiempo: 0 }).every(t => t.proporcion === 0)).toBeTrue();
  });

  it('formatea los números en español y no divide por cero', () => {
    expect(numero(12500)).toBe('12.500');
    expect(numero(1.75)).toBe('1,8');
    expect(numero(4)).toBe('4');
    expect(conUnidad(1, 'lead', 'leads')).toBe('1 lead');
    expect(conUnidad(3, 'lead', 'leads')).toBe('3 leads');
    expect(participacion(1, 3)).toBe(33);
    expect(participacion(3, 0)).toBe(0);
  });
});
