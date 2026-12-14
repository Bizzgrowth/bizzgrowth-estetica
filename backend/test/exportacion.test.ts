import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CasosExportacion } from '../src/modulos/ajustes/casos-exportacion';

/**
 * El armado del CSV es una función pura, así que se prueba directamente sin
 * levantar base de datos ni inyección de dependencias.
 */
function csvDe(cabecera: string[], filas: (string | number | null)[][]): string {
  const casos = Object.create(CasosExportacion.prototype) as CasosExportacion;
  const aCsv = (casos as unknown as {
    aCsv(c: string[], f: (string | number | null)[][]): string;
  }).aCsv.bind(casos);
  return aCsv(cabecera, filas);
}

describe('exportación CSV', () => {
  it('neutraliza las fórmulas para que Excel no las ejecute', () => {
    // Un cliente puede llamarse así: el nombre entra por el panel o por un
    // chat, sin restricción de formato.
    const csv = csvDe(
      ['nombre'],
      [['=HYPERLINK("http://malo","clic")'], ['+1+1'], ['-2'], ['@SUM(A1)'], ['\tTab']],
    );
    const lineas = csv.split('\r\n');
    assert.equal(lineas[1], `"'=HYPERLINK(""http://malo"",""clic"")"`);
    assert.equal(lineas[2], `"'+1+1"`);
    assert.equal(lineas[3], `"'-2"`);
    assert.equal(lineas[4], `"'@SUM(A1)"`);
    assert.equal(lineas[5], `"'\tTab"`);
  });

  it('deja intacto el texto normal, incluidas las tildes', () => {
    const csv = csvDe(['nombre'], [['Ana María Pérez'], ['Calle 5 # 3-20']]);
    const lineas = csv.split('\r\n');
    assert.equal(lineas[1], '"Ana María Pérez"');
    assert.equal(lineas[2], '"Calle 5 # 3-20"');
  });

  it('escapa las comillas duplicándolas, como manda el formato', () => {
    const csv = csvDe(['nota'], [['Dijo "hola" y se fue']]);
    assert.equal(csv.split('\r\n')[1], '"Dijo ""hola"" y se fue"');
  });

  it('empieza con BOM para que Excel reconozca UTF-8', () => {
    const csv = csvDe(['a'], [['b']]);
    assert.equal(csv.charCodeAt(0), 0xfeff);
  });

  it('escribe celda vacía cuando el valor es nulo', () => {
    const csv = csvDe(['a', 'b'], [[null, 3]]);
    assert.equal(csv.split('\r\n')[1], '"","3"');
  });
});
