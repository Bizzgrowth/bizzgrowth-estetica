import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PASO_SEGUNDOS,
  codigoPara,
  decodificarBase32,
  generarCodigosRecuperacion,
  generarSecretoBase32,
  pasoActual,
  uriOtpauth,
  verificarCodigo,
} from '../src/nucleo/totp';

describe('totp', () => {
  it('reproduce los vectores del RFC 6238 con la clave de ejemplo', () => {
    // El RFC usa la clave ASCII "12345678901234567890"; en base32 es la de
    // abajo. Los códigos son los publicados para SHA-1 truncado a 6 dígitos.
    const secreto = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    assert.equal(decodificarBase32(secreto).toString('utf8'), '12345678901234567890');
    // t = 59 s → paso 1
    assert.equal(codigoPara(secreto, 1), '287082');
    // t = 1111111109 s → paso 37037036
    assert.equal(codigoPara(secreto, 37_037_036), '081804');
  });

  it('acepta el código del momento y lo devuelve con su paso', () => {
    const secreto = generarSecretoBase32();
    const ahora = new Date();
    const paso = pasoActual(ahora);
    const resultado = verificarCodigo(secreto, codigoPara(secreto, paso), ahora);
    assert.equal(resultado, paso);
  });

  it('tolera un paso de desfase del reloj, pero no dos', () => {
    const secreto = generarSecretoBase32();
    const ahora = new Date();
    const paso = pasoActual(ahora);
    assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso - 1), ahora), paso - 1);
    assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso + 1), ahora), paso + 1);
    assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso - 2), ahora), null);
    assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso + 2), ahora), null);
  });

  it('rechaza el código de otro secreto y lo que no son seis dígitos', () => {
    const secreto = generarSecretoBase32();
    const ajeno = generarSecretoBase32();
    const ahora = new Date();
    assert.equal(verificarCodigo(secreto, codigoPara(ajeno, pasoActual(ahora)), ahora), null);
    assert.equal(verificarCodigo(secreto, '12345', ahora), null);
    assert.equal(verificarCodigo(secreto, 'abcdef', ahora), null);
    assert.equal(verificarCodigo(secreto, '', ahora), null);
  });

  it('el código cambia al pasar la ventana de 30 segundos', () => {
    const secreto = generarSecretoBase32();
    const base = new Date('2026-09-23T12:00:00Z');
    const despues = new Date(base.getTime() + PASO_SEGUNDOS * 1000);
    assert.notEqual(codigoPara(secreto, pasoActual(base)), codigoPara(secreto, pasoActual(despues)));
  });

  it('arma un otpauth con el emisor y el correo de la persona', () => {
    const uri = uriOtpauth('GEZDGNBVGY3TQOJQ', 'asesora@crm.local', 'Negocio Ejemplo');
    assert.match(uri, /^otpauth:\/\/totp\//);
    assert.match(uri, /secret=GEZDGNBVGY3TQOJQ/);
    assert.match(uri, /issuer=Negocio\+Ejemplo/);
    assert.match(uri, /digits=6/);
    assert.match(uri, /period=30/);
  });

  it('genera códigos de recuperación distintos y sin caracteres ambiguos', () => {
    const codigos = generarCodigosRecuperacion();
    assert.equal(codigos.length, 10);
    assert.equal(new Set(codigos).size, 10);
    for (const codigo of codigos) {
      assert.match(codigo, /^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
      // Nada que se confunda al leerlo en papel.
      assert.equal(/[01OIL]/.test(codigo), false);
    }
  });
});
