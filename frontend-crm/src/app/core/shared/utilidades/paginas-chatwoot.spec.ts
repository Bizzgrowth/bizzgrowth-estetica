import { PEDIR_CONTEXTO, conversacionDelMensaje, origenDe, tokenPorVencer } from './paginas-chatwoot';

/**
 * Lectura del contexto de la Dashboard App de Chatwoot (v4.17.1
 * `DashboardApp/Frame.vue:76-77`: `postMessage(JSON.stringify({ event:
 * 'appContext', data }), '*')`). Lo que se fija: solo cuenta lo que llega de
 * la bandeja de Chatwoot y de la ventana padre, y solo se toma el número.
 */
describe('Páginas en Chatwoot · contexto', () => {
  const chatwoot = 'https://chat.ejemplo.test';
  const padre = {};
  const contexto = (id: unknown) =>
    JSON.stringify({ event: 'appContext', data: { conversation: { id }, contact: { phone_number: '+57300' }, currentAgent: { id: 1 } } });

  it('toma el número de la conversación que manda Chatwoot', () => {
    expect(conversacionDelMensaje({ origin: chatwoot, data: contexto(41), source: padre as never }, chatwoot, padre)).toBe(41);
  });

  it('ignora lo que llega de otro origen, aunque traiga la misma forma', () => {
    expect(conversacionDelMensaje({ origin: 'https://chat.otro.ejemplo.test', data: contexto(41), source: padre as never }, chatwoot, padre)).toBeNull();
    expect(conversacionDelMensaje({ origin: chatwoot, data: contexto(41), source: padre as never }, null, padre)).toBeNull();
  });

  it('ignora lo que no viene de la ventana padre', () => {
    expect(conversacionDelMensaje({ origin: chatwoot, data: contexto(41), source: {} as never }, chatwoot, padre)).toBeNull();
  });

  it('ignora otros eventos, JSON roto e ids que no son enteros positivos', () => {
    const de = (data: unknown) => conversacionDelMensaje({ origin: chatwoot, data, source: padre as never }, chatwoot, padre);
    expect(de(PEDIR_CONTEXTO)).toBeNull();
    expect(de('{no es json')).toBeNull();
    expect(de(JSON.stringify({ event: 'otro', data: { conversation: { id: 3 } } }))).toBeNull();
    for (const id of [0, -2, 1.5, '7', null]) expect(de(contexto(id))).toBeNull();
  });

  it('el origen de la bandeja sale de su URL', () => {
    expect(origenDe('https://chat.ejemplo.test/')).toBe(chatwoot);
    expect(origenDe('http://localhost:3000')).toBe('http://localhost:3000');
    expect(origenDe('no es url')).toBeNull();
    expect(origenDe(null)).toBeNull();
  });
});

describe('Páginas en Chatwoot · token por vencer', () => {
  const token = (exp: number) => `x.${btoa(JSON.stringify({ exp })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.y`;
  const ahora = Date.UTC(2026, 9, 16, 15, 0, 0);

  it('con más de 30 s de vida no se renueva; con menos, sí', () => {
    expect(tokenPorVencer(token(ahora / 1000 + 600), ahora)).toBeFalse();
    expect(tokenPorVencer(token(ahora / 1000 + 10), ahora)).toBeTrue();
    expect(tokenPorVencer(token(ahora / 1000 - 1), ahora)).toBeTrue();
  });

  it('sin token o con un token ilegible se trata como vencido', () => {
    expect(tokenPorVencer(null, ahora)).toBeTrue();
    expect(tokenPorVencer('basura', ahora)).toBeTrue();
    expect(tokenPorVencer('a.%%%.c', ahora)).toBeTrue();
  });
});
