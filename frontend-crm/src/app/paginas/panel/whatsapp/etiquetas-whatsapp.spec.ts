import { duracion, haceCuanto, nombreTratamiento } from './etiquetas-whatsapp';

describe('etiquetas de WhatsApp', () => {
  it('nombra los tratamientos del cerebro con tildes', () => {
    expect(nombreTratamiento('consultoria-estrategica')).toBe('Consultoría estratégica');
    expect(nombreTratamiento('diseno-web-optimizacion')).toBe('Diseño web optimización');
    expect(nombreTratamiento(null)).toBe('Sin servicio');
  });

  it('escribe duraciones cortas', () => {
    expect(duracion(null)).toBe('—');
    expect(duracion(42)).toBe('42 s');
    expect(duracion(300)).toBe('5 min');
    expect(duracion(7380)).toBe('2 h 3 min');
  });

  it('dice hace cuánto en la unidad que se lee', () => {
    const ahora = Date.parse('2026-10-15T12:00:00Z');
    expect(haceCuanto('2026-10-15T11:59:30Z', ahora)).toBe('hace un momento');
    expect(haceCuanto('2026-10-15T11:45:00Z', ahora)).toBe('hace 15 min');
    expect(haceCuanto('2026-10-15T09:00:00Z', ahora)).toBe('hace 3 h');
    expect(haceCuanto('2026-10-14T10:00:00Z', ahora)).toBe('hace 1 día');
    expect(haceCuanto('2026-10-11T10:00:00Z', ahora)).toBe('hace 4 días');
    expect(haceCuanto(null, ahora)).toBe('—');
  });
});
