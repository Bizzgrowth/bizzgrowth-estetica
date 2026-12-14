import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { TEMAS_SENSIBLES_POR_DEFECTO, hablaDeTemaConfigurado, temasSensiblesDelEntorno, usarTemasSensibles, validarTemasSensibles } from '../src/motor/temas-sensibles';

describe('temas sensibles configurables', () => {
  afterEach(() => usarTemasSensibles(TEMAS_SENSIBLES_POR_DEFECTO));

  it('por defecto hay temas neutros con palabras clave', () => {
    assert.ok(TEMAS_SENSIBLES_POR_DEFECTO.length >= 3);
    const ids = TEMAS_SENSIBLES_POR_DEFECTO.map((t) => t.id);
    for (const id of ['reclamos_legales', 'emergencias', 'datos_de_salud']) assert.ok(ids.includes(id), id);
  });

  it('el entorno se lee como JSON y un valor roto vuelve a los de por defecto', () => {
    const buenos = temasSensiblesDelEntorno({ TEMAS_SENSIBLES: JSON.stringify([{ id: 'precios_especiales', etiqueta: 'precios especiales', frases: ['mayorista'] }]) });
    assert.deepEqual(buenos.map((t) => t.id), ['precios_especiales']);
    const rotos = temasSensiblesDelEntorno({ TEMAS_SENSIBLES: '{no es json' });
    assert.deepEqual(rotos, TEMAS_SENSIBLES_POR_DEFECTO);
  });

  it('validar rechaza lo mal formado', () => {
    assert.throws(() => validarTemasSensibles([{ id: '', frases: [] }]));
    assert.throws(() => validarTemasSensibles('no es lista'));
  });

  it('un tema configurado se reconoce en el texto', () => {
    usarTemasSensibles([{ id: 'precios_especiales', etiqueta: 'precios especiales', frases: ['mayorista'] }]);
    assert.equal(hablaDeTemaConfigurado('quiero precio mayorista'), true);
    assert.equal(hablaDeTemaConfigurado('hola buenas'), false);
  });
});
