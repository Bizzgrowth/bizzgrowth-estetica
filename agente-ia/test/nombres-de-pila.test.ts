/**
 * (caso dorado en vivo sobre producción): con los nombres seudonimizados, «Carolina Ortiz Vela» se
 * guardaba con apellidos «Vela» y a «Andrea Gómez» se le volvía a preguntar «¿cuáles son tus apellidos?». La lista de
 * nombres de pila separa con certeza lo que se puede; lo demás lo confirma el modelo con ella. Nombres inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { corregirSeparacion, esNombreDePila, pistaDeNombres, separarNombreCompleto } from '../src/cerebro/nombres-de-pila';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno' }));
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

describe('nombres de pila y apellidos', () => {
  it('separa con certeza: primero los de pila, después al menos un apellido que no esté en la lista', () => {
    assert.deepEqual(separarNombreCompleto(['Carolina', 'Ortiz', 'Vela']), { nombres: ['Carolina'], apellidos: ['Ortiz', 'Vela'] });
    assert.deepEqual(separarNombreCompleto(['Paula', 'Andrea', 'Castaño']), { nombres: ['Paula', 'Andrea'], apellidos: ['Castaño'] });
    assert.deepEqual(separarNombreCompleto(['claudia', 'MARCELA', 'Bernal', 'Soto']), { nombres: ['claudia', 'MARCELA'], apellidos: ['Bernal', 'Soto'] });
    assert.deepEqual(separarNombreCompleto(['Andrea', 'Gómez']), { nombres: ['Andrea'], apellidos: ['Gómez'] });
    assert.deepEqual(separarNombreCompleto(['Ana', 'de', 'la', 'Hoz']), { nombres: ['Ana'], apellidos: ['de', 'la', 'Hoz'] });
    assert.ok(esNombreDePila('Sofía') && esNombreDePila('JOHANA') && !esNombreDePila('Torres'));
  });

  it('no decide con duda: sin ninguno de pila, todos de pila o un nombre compuesto con partícula', () => {
    assert.equal(separarNombreCompleto(['Xochitl', 'Ortiz']), null);
    assert.equal(separarNombreCompleto(['María', 'José']), null);
    assert.equal(separarNombreCompleto(['María', 'del', 'Pilar', 'Gómez']), null);
    assert.equal(separarNombreCompleto(['Laura']), null);
  });

  it('corrige el registro solo moviendo palabras entre los dos campos', () => {
    assert.deepEqual(corregirSeparacion('Carolina Ortiz', 'Vela'), { nombres: 'Carolina', apellidos: 'Ortiz Vela' });
    assert.deepEqual(corregirSeparacion('Sofía Herrera', undefined), { nombres: 'Sofía', apellidos: 'Herrera' });
    assert.equal(corregirSeparacion('Carolina', 'Ortiz Vela'), null);
    assert.equal(corregirSeparacion('Xochitl Ortiz', 'Vela'), null);
  });

  it('la pista para el modelo va por marcador, sin los valores', () => {
    const p = pistaDeNombres(['soy [NOMBRE_1] [NOMBRE_2] [NOMBRE_3], cc [DOC_1]'], { '[NOMBRE_1]': 'Carolina', '[NOMBRE_2]': 'Ortiz', '[NOMBRE_3]': 'Vela' })!;
    assert.match(p, /\[NOMBRE_1\] \| \[NOMBRE_2\] \[NOMBRE_3\]/);
    assert.doesNotMatch(p, /Carolina|Ortiz|Vela/);
    assert.equal(pistaDeNombres(['soy [NOMBRE_1] [NOMBRE_2]'], { '[NOMBRE_1]': 'María', '[NOMBRE_2]': 'José' }), null);
  });

  it('en el turno: el modelo recibe la pista y, si registra «Carolina Ortiz» / «Vela», queda «Carolina» / «Ortiz Vela»', async () => {
    const c = conversacion({ seudonimiza: true, exigirDatos: true });
    const t = await c.turno('quiero una asesoría, soy Carolina Ortiz Vela, CC 52987123, tengo 29 años', [
      (m) => {
        assert.match(sistema(m), /Nombres \| apellidos/);
        assert.doesNotMatch(sistema(m), /Carolina|Ortiz|Vela/);
        return herramienta(['registrar_datos', { nombres: '[NOMBRE_1] [NOMBRE_2]', apellidos: '[NOMBRE_3]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 29 }]);
      },
      fin('Gracias, [NOMBRE_1] 🌸 Ya quedaron tus datos.'),
    ]);
    assert.equal(t.r!.datos?.nombres, 'Carolina');
    assert.equal(t.r!.datos?.apellidos, 'Ortiz Vela');
    assert.ok(t.r!.flags.includes('cerebro:nombres_separados'));
  });

  it('con la pista, si le vuelve a preguntar cuáles son sus apellidos, se corrige una vez (golden C01: tres veces)', async () => {
    const c = conversacion({ seudonimiza: true, exigirDatos: true });
    let correccion = '';
    const t = await c.turno('soy Ana Torres Gil, cc 1032456789, tengo 34', [
      fin('Gracias. Con esos tres nombres, ¿cuáles son tus apellidos?'),
      (m) => ((correccion = String(m.at(-1)?.content)), herramienta(['registrar_datos', { nombres: '[NOMBRE_1]', apellidos: '[NOMBRE_2] [NOMBRE_3]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: 34 }])),
      fin('Gracias, [NOMBRE_1] 🌸 Ya quedaron tus datos.'),
    ]);
    assert.match(correccion, /Ya se sabe cuáles son sus nombres/);
    assert.equal(t.r!.datos?.apellidos, 'Torres Gil');
  });
});
