/**
 * más espacio para el conocimiento (medido en producción, solo lectura: 3 preguntas
 * frecuentes visibles de 603 a 698 caracteres y hasta 19 de 67 fichas de más de 900 se cortaban) y el servicio en la
 * nota de traspaso (dos notas de la auditoría con un servicio que ella no había pedido). Textos inventados.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leerBuscarCatalogo, leerNegocio, leerTemasNegocio } from '../src/cerebro/contrato-catalogo';
import { estadoInicial } from '../src/cerebro/estado';
import { loQueSeSabe } from '../src/cerebro/herramientas';
import { AHORA } from './cerebro-herramientas-apoyo';

const largo = (n: number) => `${'Frase de prueba. '.repeat(Math.ceil(n / 17))}`.slice(0, n);

test('una ficha de 1.150 caracteres llega entera; de más de 1.200, hasta 1.200', () => {
  const r = leerBuscarCatalogo({ resultados: [{ nombre: 'Prueba', resumen: largo(1_150), precioDecible: null }, { nombre: 'Otra', resumen: largo(1_500), precioDecible: null }] });
  assert.equal(r!.resultados[0]!.resumen.length, 1_150);
  assert.equal(r!.resultados[1]!.resumen.length, 1_200);
});

test('un tema de 700 caracteres llega entero (antes se cortaba en 600)', () => {
  const temas = leerTemasNegocio({ temas: [{ clave: 'faq-prueba', categoria: 'pregunta_frecuente', tema: 'Prueba', valor: largo(700), porConfirmar: false }] });
  assert.equal(temas![0]!.valor.length, 700);
  const datos = leerNegocio({ datos: [{ tema: 'Prueba', valor: largo(700) }] });
  assert.equal(datos!.datos[0]!.valor.length, 700);
});

test('la nota de traspaso dice si ella eligió el servicio o si está sin confirmar', () => {
  const sinConfirmar = { ...estadoInicial(), servicio: 'Plan premium (tercio superior)', servicioCatalogo: 'Plan premium (tercio superior)' };
  assert.match(loQueSeSabe({ datos: null, estado: sinConfirmar, ahora: AHORA }), /servicio de interés: Plan premium \(tercio superior\) \(sin confirmar con ella\)/);
  const elegido = { ...sinConfirmar, servicioElegido: 'Plan premium (tercio superior)' };
  assert.match(loQueSeSabe({ datos: null, estado: elegido, ahora: AHORA }), /\(lo eligió ella\)/);
});
