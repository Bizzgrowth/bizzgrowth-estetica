import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnosParalelosDe } from '../src/nucleo/configuracion';

// AGENTE_TURNOS_PARALELOS (cuántos turnos de conversaciones distintas procesa la cola a la vez).
test('AGENTE_TURNOS_PARALELOS: vacía da 40 (sin topes chicos)', () => {
  assert.equal(turnosParalelosDe(undefined), 40);
  assert.equal(turnosParalelosDe(''), 40);
  assert.equal(turnosParalelosDe('  '), 40);
});

test('AGENTE_TURNOS_PARALELOS: un entero de 1 a 100', () => {
  assert.equal(turnosParalelosDe('1'), 1);
  assert.equal(turnosParalelosDe(' 12 '), 12);
  assert.equal(turnosParalelosDe('100'), 100);
});

test('AGENTE_TURNOS_PARALELOS: fuera de rango o no entero no arranca (no se adivina)', () => {
  for (const malo of ['0', '101', '7.5', 'diez', '-3']) {
    assert.throws(() => turnosParalelosDe(malo), /AGENTE_TURNOS_PARALELOS/, malo);
  }
});
