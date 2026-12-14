import { marcaDispositivo } from './dispositivo';

/** la marca aleatoria del navegador para el historial de accesos (no es una huella). */
describe('marcaDispositivo', () => {
  afterEach(() => localStorage.removeItem('crm.dispositivo'));

  it('la crea una vez y la repite; sobrevive mientras no se borren los datos del sitio', () => {
    localStorage.removeItem('crm.dispositivo');
    const primera = marcaDispositivo();
    expect(primera).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(marcaDispositivo()).toBe(primera);
    expect(localStorage.getItem('crm.dispositivo')).toBe(primera);
  });

  it('una guardada con forma rara se cambia por una nueva', () => {
    localStorage.setItem('crm.dispositivo', '<x>');
    expect(marcaDispositivo()).not.toBe('<x>');
  });
});
