import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VerificadorFirma } from '../src/nucleo/firma-webhook';
import { Limitador, claveDelLimite } from '../src/nucleo/limitador';

describe('limitador de peticiones', () => {
  it('deja pasar hasta el tope y bloquea a partir de ahí', () => {
    const limitador = new Limitador();
    for (let i = 0; i < 100; i += 1) {
      assert.equal(limitador.permitir('1.2.3.4'), true, `la petición ${i + 1} debería pasar`);
    }
    assert.equal(limitador.permitir('1.2.3.4'), false);
  });

  it('cuenta por origen: una IP saturada no bloquea a las demás', () => {
    const limitador = new Limitador();
    for (let i = 0; i < 100; i += 1) limitador.permitir('1.2.3.4');
    assert.equal(limitador.permitir('1.2.3.4'), false);
    assert.equal(limitador.permitir('5.6.7.8'), true);
  });

  it('aplica un tope mucho menor al inicio de sesión', () => {
    const limitador = new Limitador();
    for (let i = 0; i < 10; i += 1) {
      assert.equal(limitador.permitir('1.2.3.4', true), true);
    }
    // El 11º intento de login se rechaza…
    assert.equal(limitador.permitir('1.2.3.4', true), false);
    // …pero el resto de la API sigue disponible para esa misma IP.
    assert.equal(limitador.permitir('1.2.3.4'), true);
  });

  it('informa cuántas peticiones quedan', () => {
    const limitador = new Limitador();
    assert.equal(limitador.restantes('9.9.9.9'), 100);
    limitador.permitir('9.9.9.9');
    limitador.permitir('9.9.9.9');
    assert.equal(limitador.restantes('9.9.9.9'), 98);
  });

  // en producción `req.ip` es el nginx del panel, así que todo el CRM compartía una sola cuota.
  describe('de quién se cuentan las peticiones', () => {
    const NGINX = '172.18.0.5';
    const tokenDe = (token: string) => (token === 'valido-ana' ? 'usuario-ana' : token === 'valido-beto' ? 'usuario-beto' : null);

    it('con una sesión válida, la persona: dos asesoras tras el mismo nginx y la misma IP no comparten cuota', () => {
      const cabeceras = (token: string) => ({ authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.10, 172.18.0.2' });
      const ana = claveDelLimite(cabeceras('valido-ana'), NGINX, false, tokenDe);
      const beto = claveDelLimite(cabeceras('valido-beto'), NGINX, false, tokenDe);
      assert.deepEqual([ana, beto], ['usuario:usuario-ana', 'usuario:usuario-beto']);
      const limitador = new Limitador();
      for (let i = 0; i < 600; i += 1) limitador.permitir(ana);
      assert.equal(limitador.permitir(ana), false);
      assert.equal(limitador.permitir(beto), true);
    });

    // QA: con 100 por minuto el panel sacaba al login con uso normal (8-10 pantallas en un minuto).
    it('una persona con sesión tiene 600 por minuto; una IP sin sesión, 100', () => {
      const limitador = new Limitador();
      for (let i = 0; i < 100; i += 1) limitador.permitir('ip:203.0.113.10');
      assert.equal(limitador.permitir('ip:203.0.113.10'), false);
      for (let i = 0; i < 150; i += 1) assert.equal(limitador.permitir('usuario:ana'), true);
      assert.equal(limitador.restantes('usuario:ana'), 450);
    });

    it('Retry-After: los segundos que faltan para abrir la ventana, entre 1 y 60', () => {
      const limitador = new Limitador();
      assert.equal(limitador.segundosParaReintentar('ip:1.1.1.1'), 1);
      limitador.permitir('ip:1.1.1.1');
      const s = limitador.segundosParaReintentar('ip:1.1.1.1');
      assert.ok(s >= 1 && s <= 60, String(s));
    });

    it('sin sesión, con un token que no verifica y en el inicio de sesión: la IP pública del cliente, no la del nginx', () => {
      const xff = { 'x-forwarded-for': '203.0.113.10, 172.18.0.2' };
      assert.equal(claveDelLimite(xff, NGINX, false, tokenDe), 'ip:203.0.113.10');
      assert.equal(claveDelLimite({ ...xff, authorization: 'Bearer inventado' }, NGINX, false, tokenDe), 'ip:203.0.113.10');
      assert.equal(claveDelLimite({ ...xff, authorization: 'Bearer valido-ana' }, NGINX, true, tokenDe), 'ip:203.0.113.10');
      // Un valor inventado por el navegador queda a la izquierda del que pone el borde: no se elige.
      assert.equal(claveDelLimite({ 'x-forwarded-for': '8.8.8.8, 203.0.113.10, 172.18.0.2' }, NGINX, false, tokenDe), 'ip:203.0.113.10');
      // Sin proxies (desarrollo): la del socket.
      assert.equal(claveDelLimite({}, '127.0.0.1', false, tokenDe), 'ip:127.0.0.1');
    });
  });
});

describe('firma de webhooks', () => {
  const verificador = new VerificadorFirma('secreto-de-prueba');
  const cuerpo = '{"evento":"mensaje","id":"abc"}';
  const ahora = new Date('2026-09-24T12:00:00Z');
  const marca = String(Math.floor(ahora.getTime() / 1000));

  it('acepta una firma correcta dentro de la ventana', () => {
    const firma = verificador.calcular(cuerpo, marca);
    assert.doesNotThrow(() =>
      verificador.verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: marca }, ahora),
    );
  });

  it('rechaza un cuerpo alterado tras firmar', () => {
    const firma = verificador.calcular(cuerpo, marca);
    assert.throws(
      () =>
        verificador.verificar(
          { cuerpoCrudo: '{"evento":"mensaje","id":"OTRO"}', firma, marcaTiempo: marca },
          ahora,
        ),
      /firma del webhook no es válida/,
    );
  });

  it('rechaza una firma de otro secreto', () => {
    const ajeno = new VerificadorFirma('otro-secreto');
    const firma = ajeno.calcular(cuerpo, marca);
    assert.throws(
      () => verificador.verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: marca }, ahora),
      /firma del webhook no es válida/,
    );
  });

  it('rechaza una petición reenviada fuera de la ventana de 5 minutos', () => {
    const firma = verificador.calcular(cuerpo, marca);
    const seisMinutosDespues = new Date(ahora.getTime() + 6 * 60_000);
    assert.throws(
      () =>
        verificador.verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: marca }, seisMinutosDespues),
      /fuera de la ventana de tiempo/,
    );
  });

  it('acepta un desfase de reloj dentro de la tolerancia', () => {
    const firma = verificador.calcular(cuerpo, marca);
    const cuatroMinutosDespues = new Date(ahora.getTime() + 4 * 60_000);
    assert.doesNotThrow(() =>
      verificador.verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: marca }, cuatroMinutosDespues),
    );
  });

  it('rechaza una marca de tiempo que no es un número', () => {
    assert.throws(
      () => verificador.verificar({ cuerpoCrudo: cuerpo, firma: 'da-igual', marcaTiempo: 'ayer' }, ahora),
      /Marca de tiempo/,
    );
  });

  it('no se puede cambiar la marca de tiempo sin invalidar la firma', () => {
    // La marca va dentro de lo firmado, no solo en una cabecera aparte.
    const firma = verificador.calcular(cuerpo, marca);
    const marcaMovida = String(Number(marca) + 60);
    assert.throws(
      () =>
        verificador.verificar(
          { cuerpoCrudo: cuerpo, firma, marcaTiempo: marcaMovida },
          new Date(ahora.getTime() + 60_000),
        ),
      /firma del webhook no es válida/,
    );
  });
});
