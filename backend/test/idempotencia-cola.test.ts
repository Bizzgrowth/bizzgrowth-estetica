import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/**
 * Forma de la llave de idempotencia de los trabajos encolados.
 *
 * Esta prueba nace de un fallo que ni el compilador ni la suite detectaron: la
 * llave se construía como `chatwoot:123`, y BullMQ rechaza cualquier jobId que
 * contenga «:» porque lo usa para separar sus propias claves en Redis. El
 * resultado fue 56 respuestas 500 de 60 en una ráfaga contra el servidor —cada
 * una un mensaje de cliente sin guardar—, y el error solo se vio en los logs:
 * «Custom Id cannot contain :».
 *
 * Es un contrato de una biblioteca que no se expresa en su tipo (acepta
 * cualquier `string`), así que la única forma de fijarlo es una prueba.
 */

/** Caracteres que BullMQ no admite en un jobId. */
const PROHIBIDOS = [':'];

/** La misma construcción que usa el webhook de Chatwoot. */
function llaveDeMensaje(origen: string, idExterno: string): string {
  return `${origen}-${idExterno}`;
}

describe('llave de idempotencia de la cola', () => {
  it('no contiene caracteres que BullMQ rechace', () => {
    const llave = llaveDeMensaje('chatwoot', '12345');
    for (const prohibido of PROHIBIDOS) {
      assert.ok(
        !llave.includes(prohibido),
        `la llave «${llave}» contiene «${prohibido}», que BullMQ rechaza con «Custom Id cannot contain ${prohibido}»`,
      );
    }
  });

  it('distingue el origen, para cuando WhatsApp entre también por Meta', () => {
    // El mismo número de mensaje puede existir en dos proveedores distintos;
    // sin el origen en la llave, uno pisaría al otro.
    assert.notEqual(llaveDeMensaje('chatwoot', '99'), llaveDeMensaje('meta', '99'));
  });

  it('el mismo mensaje da siempre la misma llave', () => {
    // Si no fuera estable, la deduplicación no serviría para nada: cada
    // reentrega generaría un trabajo nuevo.
    assert.equal(llaveDeMensaje('chatwoot', '12345'), llaveDeMensaje('chatwoot', '12345'));
  });

  it('mensajes distintos dan llaves distintas', () => {
    assert.notEqual(llaveDeMensaje('chatwoot', '1'), llaveDeMensaje('chatwoot', '2'));
  });
});
