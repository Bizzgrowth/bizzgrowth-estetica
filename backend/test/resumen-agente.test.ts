/**
 * el resumen de la ficha que lee el agente llega hasta 1.200 caracteres (antes 900; medido
 * en producción: hasta 19 de 67 fichas pasaban de 900 y perdían sus últimas frases). Texto inventado.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resumenAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';

test('una ficha de unos 1.100 caracteres llega entera, cortada por frases y nunca por encima de 1.200', () => {
  const frase = 'Frase de prueba con información confirmada. ';
  const campos = { paraQuien: frase.repeat(6), sesiones: null, duracionServicio: null, recuperacionCuidados: frase.repeat(8), resultados: null, duracionEfecto: frase.repeat(4), ademas: null } as never;
  const r = resumenAgente({ descripcion: frase.repeat(4), campos });
  assert.ok(r.length > 900 && r.length <= 1_200, `largo ${r.length}`);
  assert.match(r, /Cuánto dura el efecto: /, 'la última sección ya no se pierde');
  const muy = resumenAgente({ descripcion: frase.repeat(40), campos });
  assert.ok(muy.length <= 1_200 && muy.endsWith('.'), `largo ${muy.length}`);
});
