/**
 * (despliegue de 98759a11): el camino de reglas del agente manda al apartar la clave de su base
 * («servicio-de-ejemplo-tercio-superior-»), no el nombre del catálogo («Servicio de ejemplo (tercio superior)»). La
 * comparación del CRM las tiene que tomar como el mismo servicio; y «Asesoría» sola sigue sin contar.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { esAsesoriaSola, nombreComparable } from '../src/modulos/agenda-ia/casos-agenda-ia';

describe('agenda de la IA · el servicio del agente contra el nombre del catálogo', () => {
  const pares: [string, string][] = [
    ['servicio-de-ejemplo-tercio-superior-', 'Servicio de ejemplo (tercio superior)'],
    ['servicio-j-extras-', 'Servicio J (extras)'],
    ['total-face', 'Total Face'],
    ['servicio-g', 'Servicio G'],
    ['  Limpieza   profunda ', 'Limpieza profunda'],
  ];
  for (const [delAgente, delCatalogo] of pares) {
    it(`«${delAgente}» es «${delCatalogo}»`, () => {
      assert.equal(nombreComparable(delAgente), nombreComparable(delCatalogo));
    });
  }
  it('servicios distintos no se confunden', () => {
    assert.notEqual(nombreComparable('servicio-de-ejemplo-tercio-superior-'), nombreComparable('Servicio de ejemplo (cuello)'));
    assert.notEqual(nombreComparable('total-face'), nombreComparable('Total Face plus'));
  });
  it('«Asesoría» sola sigue sin contar como servicio, con o sin signos', () => {
    assert.equal(esAsesoriaSola('Asesoría'), true);
    assert.equal(esAsesoriaSola('asesoria'), true);
    assert.equal(esAsesoriaSola('asesoría-'), true);
    assert.equal(esAsesoriaSola('Asesoría general'), false);
  });
});
