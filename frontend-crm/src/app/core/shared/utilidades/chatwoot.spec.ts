import { urlChatwoot } from './chatwoot';

/** El enlace a la bandeja de Chatwoot: fijado por entorno o deducido del dominio. */
describe('urlChatwoot', () => {
  it('si el entorno la fija, usa esa', () => {
    expect(urlChatwoot({ protocol: 'http:', host: 'localhost:4200' }, 'http://localhost:3000')).toBe('http://localhost:3000');
  });

  it('en producción la deduce: crm.<dominio> → chat.<dominio>', () => {
    expect(urlChatwoot({ protocol: 'https:', host: 'crm.ejemplo.test' }, null)).toBe('https://chat.ejemplo.test');
    expect(urlChatwoot({ protocol: 'https:', host: 'crm.negocioejemplo.com' }, null)).toBe('https://chat.negocioejemplo.com');
  });

  it('en el entorno de pruebas: uat-crm.<dominio> → uat-chat.<dominio>', () => {
    expect(urlChatwoot({ protocol: 'https:', host: 'uat-crm.ejemplo.test' }, null)).toBe('https://uat-chat.ejemplo.test');
  });

  it('si el dominio no sigue la convención, no inventa un enlace', () => {
    expect(urlChatwoot({ protocol: 'https:', host: 'panel.ejemplo.com' }, null)).toBeNull();
    expect(urlChatwoot(null, null)).toBeNull();
  });
});
