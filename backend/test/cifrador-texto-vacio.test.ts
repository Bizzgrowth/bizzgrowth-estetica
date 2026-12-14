import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Cifrador } from '../src/nucleo/cifrador';
import type { Configuracion } from '../src/nucleo/configuracion';

const cifrador = new Cifrador({ cifradoClave: Buffer.alloc(32, 7) } as unknown as Configuracion);

describe('Cifrador', () => {
  it('un texto vacío se cifra y se descifra (la ficha de un cliente anonimizada guarda su teléfono así)', () => {
    assert.equal(cifrador.descifrar(cifrador.cifrar('')), '');
  });
  it('un texto normal sigue igual y un sobre roto sigue fallando', () => {
    assert.equal(cifrador.descifrar(cifrador.cifrar('Ana')), 'Ana');
    assert.throws(() => cifrador.descifrar('v1.abc'), /sobre_cifrado_invalido/);
    assert.throws(() => cifrador.descifrar('texto plano'), /sobre_cifrado_invalido/);
  });
});
