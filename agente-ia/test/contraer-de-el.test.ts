/**
 * Las frases que el código arma con un día («el cupo de el martes…») salen con la contracción: «del», «al».
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cuandoHumano } from '../src/cerebro/estado';
import { contraerDeEl } from '../src/motor/agenda-tiempo';

describe('contraerDeEl', () => {
  it('«de el» y «a el» pasan a «del» y «al»', () => {
    assert.equal(contraerDeEl('el cupo de el martes 1 de diciembre'), 'el cupo del martes 1 de diciembre');
    assert.equal(contraerDeEl('Pasamos a el miércoles 2 de diciembre'), 'Pasamos al miércoles 2 de diciembre');
    assert.equal(contraerDeEl('De el lunes'), 'Del lunes');
  });

  it('no toca «de» ni «a» sin «el» detrás, ni palabras que terminan en «de» o «a»', () => {
    assert.equal(contraerDeEl('el cupo de mañana, de hoy, a las 9:00 a. m.'), 'el cupo de mañana, de hoy, a las 9:00 a. m.');
    assert.equal(contraerDeEl('verde el martes; casa el lunes'), 'verde el martes; casa el lunes');
  });

  it('con el día que arma cuandoHumano: «de el martes…» sale «del martes…»', () => {
    const frase = contraerDeEl(`el cupo de ${cuandoHumano('2026-12-01T14:00:00-05:00', new Date('2026-11-20T12:00:00-05:00'))}`);
    assert.match(frase, /^el cupo del martes 1 de diciembre a las /);
    assert.doesNotMatch(frase, /\bde el\b/);
  });
});
