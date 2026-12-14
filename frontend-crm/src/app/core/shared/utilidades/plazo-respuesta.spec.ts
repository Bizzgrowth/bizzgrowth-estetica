import { duracionEnPalabras, textoPlazoRespuesta } from './plazo-respuesta';

describe('plazo de primera respuesta en palabras', () => {
  const ahora = Date.parse('2026-11-28T15:00:00Z');
  const minutos = (n: number) => n * 60_000;

  it('dice la duración en minutos, horas o días, nunca en porcentaje', () => {
    expect(duracionEnPalabras(0)).toBe('1 min');
    expect(duracionEnPalabras(minutos(40))).toBe('40 min');
    expect(duracionEnPalabras(minutos(60 * 5 + 20))).toBe('5 h');
    expect(duracionEnPalabras(minutos(60 * 47))).toBe('47 h');
    expect(duracionEnPalabras(minutos(60 * 24 * 2))).toBe('2 días');
    expect(duracionEnPalabras(minutos(60 * 24 * 21 + 30))).toBe('21 días');
  });

  it('un lead que pasó el plazo hace días dice «Vencido hace N días», sin porcentaje', () => {
    const texto = textoPlazoRespuesta({ porcentajeSla: 30737, slaVenceEn: new Date(ahora - minutos(60 * 24 * 3)).toISOString(), minutosDesdeCreacion: 60 * 24 * 3 + 15 }, ahora);
    expect(texto).toBe('Vencido hace 3 días');
    expect(texto).not.toContain('%');
  });

  it('dentro del plazo dice cuánto falta', () => {
    expect(textoPlazoRespuesta({ porcentajeSla: 60, slaVenceEn: new Date(ahora + minutos(6)).toISOString(), minutosDesdeCreacion: 9 }, ahora)).toBe('Vence en 6 min');
  });

  it('con primera respuesta dice «Respondido»; sin vencimiento, cuánto lleva esperando', () => {
    expect(textoPlazoRespuesta({ porcentajeSla: null, slaVenceEn: null, minutosDesdeCreacion: 500 }, ahora)).toBe('Respondido');
    expect(textoPlazoRespuesta({ porcentajeSla: 10, slaVenceEn: null, minutosDesdeCreacion: 125 }, ahora)).toBe('Sin respuesta hace 2 h');
  });
});
