import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Emisor, type Fetch } from '../src/emisor';
import { firmaValida, firmar } from '../src/meta/firma';
import { configuracion, SECRETO } from './apoyo';
import { chatwootAceptaFirma } from './oraculo-chatwoot';

describe('firma X-Hub-Signature-256', () => {
  it('coincide con un vector calculado aparte (Python hmac)', () => {
    assert.equal(
      firmar(SECRETO, '{"object":"whatsapp_business_account","entry":[]}'),
      'sha256=298f983f3fd92573119e859d2283cdf5f220da981e8904b7e1a675309e624990',
    );
    // Bytes UTF-8, no código de caracteres: tildes y comillas angulares.
    assert.equal(firmar(SECRETO, 'ñandú «café»'), 'sha256=6b4209648006dbc90a50e48cba204f6d5d4159a2867aa0b84d0fd0787d9a2a1e');
  });

  it('Chatwoot la acepta; un byte cambiado, otro secreto o sin prefijo, no', () => {
    const cuerpo = '{"a":1}';
    const f = firmar(SECRETO, cuerpo);
    assert.ok(chatwootAceptaFirma([SECRETO], cuerpo, f));
    assert.ok(!chatwootAceptaFirma([SECRETO], '{"a":2}', f));
    assert.ok(!chatwootAceptaFirma(['otro-secreto'], cuerpo, f));
    assert.ok(!chatwootAceptaFirma([SECRETO], cuerpo, f.replace('sha256=', '')));
    assert.ok(firmaValida(SECRETO, cuerpo, f) && !firmaValida(SECRETO, cuerpo, undefined));
  });
});

function fetchFalso(codigos: (number | 'red')[]) {
  const llamadas: { url: string; init: RequestInit }[] = [];
  const fn: Fetch = async (url, init) => {
    llamadas.push({ url: String(url), init: init ?? {} });
    const c = codigos[Math.min(llamadas.length - 1, codigos.length - 1)]!;
    if (c === 'red') throw new Error('ECONNREFUSED');
    return new Response(c === 200 ? '' : 'x', { status: c });
  };
  return { fn, llamadas };
}

describe('emisor de webhooks', () => {
  const conf = configuracion({ CHATWOOT_URL: 'http://chatwoot:3000' });

  it('POST a /webhooks/whatsapp/+número con la firma de los bytes exactos', async () => {
    const f = fetchFalso([200]);
    const r = await new Emisor(conf, f.fn, async () => {}).enviar('{"x":"ñ"}');
    assert.deepEqual(r, { ok: true, codigo: 200, intentos: 1 });
    assert.equal(f.llamadas[0]!.url, 'http://chatwoot:3000/webhooks/whatsapp/+573909990001');
    const h = f.llamadas[0]!.init.headers as Record<string, string>;
    assert.ok(chatwootAceptaFirma([SECRETO], '{"x":"ñ"}', h['X-Hub-Signature-256']));
    assert.equal(f.llamadas[0]!.init.body, '{"x":"ñ"}');
  });

  it('reintenta los 5xx y la red con esperas acotadas, y se rinde', async () => {
    const esperas: number[] = [];
    const f = fetchFalso([500, 'red', 503, 502, 500]);
    const r = await new Emisor(conf, f.fn, async (ms) => void esperas.push(ms)).enviar('{}');
    assert.equal(r.ok, false);
    assert.equal(f.llamadas.length, 4, '1 intento + 3 reintentos');
    assert.deepEqual(esperas, conf.reintentosWebhookMs);
  });

  it('un 5xx seguido de 200 queda entregado', async () => {
    const f = fetchFalso([500, 200]);
    const r = await new Emisor(conf, f.fn, async () => {}).enviar('{}');
    assert.deepEqual([r.ok, r.intentos], [true, 2]);
  });

  it('un 401 (firma rechazada) no se reintenta', async () => {
    const f = fetchFalso([401, 200]);
    const r = await new Emisor(conf, f.fn, async () => {}).enviar('{}');
    assert.deepEqual([r.ok, r.codigo, f.llamadas.length], [false, 401, 1]);
  });
});
