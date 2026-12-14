import { generarContrasenaTemporal } from './generar-contrasena';

describe('generarContrasenaTemporal', () => {
  it('es fuerte: 16 caracteres con mayúscula, minúscula, número y símbolo, sin letras confusas', () => {
    for (let i = 0; i < 200; i++) {
      const clave = generarContrasenaTemporal();
      expect(clave.length).toBe(16);
      expect(clave).toMatch(/[A-Z]/);
      expect(clave).toMatch(/[a-z]/);
      expect(clave).toMatch(/[0-9]/);
      expect(clave).toMatch(/[#$%&*+=?@-]/);
      expect(clave).not.toMatch(/[01OlIo]/);
    }
  });

  it('cada llamada da una distinta', () => {
    const claves = new Set(Array.from({ length: 50 }, () => generarContrasenaTemporal()));
    expect(claves.size).toBe(50);
  });
});
