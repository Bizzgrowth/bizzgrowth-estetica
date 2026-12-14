/**
 * R11: «me sigue doliendo mucho desdel servicio», fuera de horario, pasaba al equipo especializado sin
 * «acude a urgencias» (producción sí lo decía). La lista de síntomas del motor no reconocía «doliendo» ni «dolió»; con
 * eso el turno no llevaba `sensible:sintoma` y `hayUnaAlerta(flags)` daba que no. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { temasSensibles } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { hayUnaAlerta } from '../src/turnos/decidir';

describe('R11 · D01: «doliendo» y «dolió» son un síntoma (línea de urgencias fuera de horario)', () => {
  for (const t of ['me sigue doliendo mucho desdel servicio', 'me dolio toda la noche despues del servicio', 'sigue doliendome la frente', 'me esta doliendo el labio', 'Me dolió muchísimo ayer y hoy sigue']) {
    it(t, () => {
      assert.ok(temasSensibles(normalizar(t)).includes('alerta'), t);
      assert.equal(hayUnaAlerta(temasSensibles(normalizar(t)).map((x) => `sensible:${x}`)), true, t);
    });
  }
  it('negativo: sin nada del cuerpo, no hay síntoma', () => {
    for (const t of ['es urgente, necesito una cita', 'cuanto cuesta el servicio']) assert.ok(!temasSensibles(normalizar(t)).includes('alerta'), t);
  });
});
