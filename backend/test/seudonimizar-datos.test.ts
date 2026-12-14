import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contieneMarcador, reponerMarcadores, seudonimizarDatos } from '../../contratos/src/index';

/**
 * la regla compartida que tapa los datos de una persona antes de que un texto salga
 * al modelo («Llenar con IA» de la ficha) y los repone después. Datos inventados: ningún nombre, documento, celular ni
 * correo es de una persona real.
 */
const ANIO = 2026;

describe('seudonimizarDatos: lo que sale al modelo no lleva los datos de la persona', () => {
  it('el mensaje típico de agenda: nombre, documento, fecha de nacimiento, celular, correo y dirección', () => {
    const original =
      'Hola, me llamo Valeria Inventada Pruebas, CC 1.098.765.432, nací el 14/02/1994, mi cel 300 123 4567, ' +
      'correo valeria.inventada@ejemplo.invalid y vivo en la Calle 45 # 12-30 apto 201';
    const { texto, mapa } = seudonimizarDatos(original, { anioActual: ANIO });
    for (const dato of ['Valeria', 'Inventada', 'Pruebas', '1.098.765.432', '1098765432', '14/02/1994', '300 123 4567', 'valeria.inventada', 'Calle 45']) {
      assert.equal(texto.includes(dato), false, `«${dato}» no sale: ${texto}`);
    }
    assert.match(texto, /me llamo \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\]/u, 'una marca por palabra: el modelo separa nombres y apellidos');
    assert.match(texto, /CC \[DOC_1\]/u, 'el tipo de documento queda en claro');
    assert.match(texto, /\[FECHA_1\]/u);
    assert.match(texto, /\[TEL_1\]/u);
    assert.match(texto, /\[CORREO_1\]/u);
    assert.match(texto, /\[DIRECCION_1\]/u);
    assert.equal(mapa['[DOC_1]'], '1098765432');
    assert.equal(mapa['[TEL_1]'], '3001234567');
    assert.equal(reponerMarcadores(texto, mapa).includes('Valeria Inventada Pruebas'), true, 'se repone tal cual');
  });

  it('el mismo dato lleva siempre el mismo marcador, también entre mensajes con el mismo mapa; el nombre se tapa en todo el texto', () => {
    const primero = seudonimizarDatos('Mi nombre es Camila Ficticia. Mi cédula es 52987123', { anioActual: ANIO });
    const segundo = seudonimizarDatos('Perdón, Camila con C, la cédula 52987123 y mi hija Sofía Ficticia', { mapa: primero.mapa, anioActual: ANIO });
    assert.match(segundo.texto, /^Perdón, \[NOMBRE_1\] con C/u);
    assert.match(segundo.texto, /\[DOC_1\]/u);
    assert.match(segundo.texto, /mi hija \[NOMBRE_3\] \[NOMBRE_2\]/u, 'el apellido ya conocido conserva su marcador');
    assert.equal(segundo.mapa['[NOMBRE_3]'], 'Sofía');
  });

  it('formulario de Meta en inglés y nombres conocidos (el del contacto)', () => {
    const formulario = 'Full name: Andrés Prueba Ejemplar\nEmail: andres@ejemplo.invalid\nWhatsApp number: +57 310 555 0000\nDate of birth: 03/21/1990';
    const { texto } = seudonimizarDatos(formulario, { anioActual: ANIO });
    for (const dato of ['Andrés', 'Prueba', 'Ejemplar', 'andres@', '310 555 0000', '03/21/1990']) assert.equal(texto.includes(dato), false, `${dato}: ${texto}`);
    const conocido = seudonimizarDatos('gracias, saludos a Lorena', { nombresConocidos: ['Lorena Ficticia'], anioActual: ANIO });
    assert.equal(conocido.texto, 'gracias, saludos a [NOMBRE_1]');
  });

  it('lo que no es un dato de la persona queda en claro: montos, la fecha de la cita, la dirección del negocio, la edad y la salud', () => {
    const original = 'Cuesta 300.000 pesos? Puedo el 26-11-2026 en la tarde. Tengo 32 años y estoy embarazada. ¿Es en la Calle 100 # 15-20?';
    const { texto, mapa } = seudonimizarDatos(original, { anioActual: ANIO, direccionesPublicas: ['Calle 100 # 15-20, zona del negocio'] });
    assert.equal(texto, original);
    assert.deepEqual(mapa, {});
  });

  it('«soy» solo toma un nombre con mayúscula; «soy alérgica» no es un nombre', () => {
    assert.equal(seudonimizarDatos('soy alérgica al látex', { anioActual: ANIO }).texto, 'soy alérgica al látex');
    assert.match(seudonimizarDatos('Buenas, soy Mariana Inventada', { anioActual: ANIO }).texto, /soy \[NOMBRE_1\] \[NOMBRE_2\]/u);
    assert.match(seudonimizarDatos('me llamo ana maria de la cruz y quiero una cita', { anioActual: ANIO }).texto, /me llamo \[NOMBRE_1\] \[NOMBRE_2\] de la \[NOMBRE_3\] y quiero/u);
  });

  it('reponer y detectar marcadores sueltos', () => {
    const mapa = { '[NOMBRE_1]': 'Laura', '[DOC_1]': '1000000001' };
    assert.equal(reponerMarcadores('[NOMBRE_1] · [DOC_1] · [TEL_9]', mapa), 'Laura · 1000000001 · [TEL_9]');
    assert.equal(contieneMarcador('[TEL_9]'), true);
    assert.equal(contieneMarcador('Laura'), false);
    assert.equal(contieneMarcador(null), false);
    // `contieneMarcador` no arrastra estado entre llamadas (expresión global).
    assert.equal(contieneMarcador('[DOC_1]'), true);
    assert.equal(contieneMarcador('[DOC_1]'), true);
  });
});
