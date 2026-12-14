import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MotorAgendaIa } from '../src/modulos/agenda-ia/motor-agenda-ia';
import {
  calcularTareas,
  diaSemanaBogota,
  domingoDePascua,
  esHabil,
  fechaBogota,
  FESTIVOS_NACIONALES,
  festivosColombiaDelAnio,
  siguienteHabil,
  type HitoCalculable,
} from '../src/modulos/protocolos/motor-protocolos';
import { festivosDelPais, nombreDelFestivo, paisDeFestivos } from '../src/nucleo/festivos';
import { FESTIVOS_CONOCIDOS_HASTA, fueraDeVentana } from '../src/modulos/supervision/envio-campanas';

/**
 * Opción `PAIS_FESTIVOS=CO` (la de por defecto): los festivos de Colombia de 2026 y 2027 en `FESTIVOS_NACIONALES`,
 * calculados con la Ley 51 de 1983, Art. 1 y el cómputo gregoriano de la Pascua. La lista es la única de festivos
 * del CRM: la usan los controles de protocolos, la ventana de campañas y el calendario de la IA. Los demás países
 * se añaden a `PAISES_FESTIVOS` (`src/nucleo/festivos.ts`); con `ninguno` no hay festivos nacionales.
 */

/**
 * Domingos de Pascua 2000-2050 según `ncal -e <año>` (macOS):
 * una implementación independiente de la del CRM.
 */
const PASCUA_NCAL = [
  '2000-04-23', '2001-04-15', '2002-03-31', '2003-04-20', '2004-04-11', '2005-03-27', '2006-04-16', '2007-04-08',
  '2008-03-23', '2009-04-12', '2010-04-04', '2011-04-24', '2012-04-08', '2013-03-31', '2014-04-20', '2015-04-05',
  '2016-03-27', '2017-04-16', '2018-04-01', '2019-04-21', '2020-04-12', '2021-04-04', '2022-04-17', '2023-04-09',
  '2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2028-04-16', '2029-04-01', '2030-04-21', '2031-04-13',
  '2032-03-28', '2033-04-17', '2034-04-09', '2035-03-25', '2036-04-13', '2037-04-05', '2038-04-25', '2039-04-10',
  '2040-04-01', '2041-04-21', '2042-04-06', '2043-03-29', '2044-04-17', '2045-04-09', '2046-03-25', '2047-04-14',
  '2048-04-05', '2049-04-18', '2050-04-10',
];

/** Los festivos que fija `CLAUDE.md`  para la ventana del proyecto. */
const DE_CLAUDE_MD = ['2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25', '2027-01-01'];

const delAnio = (anio: number) => [...FESTIVOS_NACIONALES].filter(fecha => fecha.startsWith(`${anio}-`));
const lunes = (fecha: string) => new Date(`${fecha}T12:00:00Z`).getUTCDay() === 1;
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;

function hito(parcial: Partial<HitoCalculable>): HitoCalculable {
  return {
    hitoId: 'h',
    orden: 1,
    nombre: 'Hito',
    tipo: 'control',
    diasDesdeServicio: 21,
    ventanaDias: 2,
    pideFoto: false,
    ...parcial,
  };
}

describe('festivos · la Pascua y la Ley 51 de 1983', () => {
  it('el domingo de Pascua coincide con `ncal -e` de 2000 a 2050', () => {
    for (const esperado of PASCUA_NCAL) {
      const anio = Number(esperado.slice(0, 4));
      assert.equal(domingoDePascua(anio), esperado, String(anio));
      assert.equal(new Date(`${esperado}T12:00:00Z`).getUTCDay(), 0, `${esperado} es domingo`);
    }
  });

  it('el cálculo reproduce los festivos de 2026 que ya estaban en la lista, sin faltar ni sobrar ninguno', () => {
    // la lista cubre el año 2026 entero (antes empezaba, la ventana del proyecto); los de esa
    // ventana siguen siendo los mismos.
    const lista2026 = delAnio(2026);
    assert.deepEqual(lista2026, festivosColombiaDelAnio(2026));
    assert.deepEqual(lista2026.filter(fecha => fecha >= '2026-10-12'), ['2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25']);
  });

  it('el cálculo da los festivos que fija CLAUDE.md  (y 1-ene-2027)', () => {
    const calculados = new Set([...festivosColombiaDelAnio(2026), ...festivosColombiaDelAnio(2027)]);
    for (const fecha of DE_CLAUDE_MD) {
      assert.ok(calculados.has(fecha), `${fecha} sale del cálculo`);
      assert.ok(FESTIVOS_NACIONALES.has(fecha), `${fecha} está en la lista`);
    }
    // Los dos trasladados de : cae domingo y, miércoles.
    assert.ok(lunes('2026-11-02') && lunes('2026-11-16'));
  });

  it('los 18 festivos de 2027 de la lista son exactamente los del cálculo (nada tecleado a mano)', () => {
    const calculados = festivosColombiaDelAnio(2027);
    assert.equal(calculados.length, 18, ': 13 días fijos y 5 fiestas móviles, sin coincidencias en 2027');
    assert.deepEqual(delAnio(2027), calculados);
    // la lista ya no termina en 2027 (después la agenda y las campañas se detenían): cada año, hasta 2100,
    // es exactamente el cálculo.
    for (const anio of [2028, 2035, 2050, 2100]) assert.deepEqual(delAnio(anio), festivosColombiaDelAnio(anio), String(anio));
    assert.equal([...FESTIVOS_NACIONALES].sort().at(-1), '2100-12-25');
  });

  it('2027 según la regla: lo trasladable cae en lunes y lo fijo se queda en su fecha', () => {
    const calculados = festivosColombiaDelAnio(2027);
    // Pascua 28-mar-2027: Jueves y Viernes Santo no se trasladan.
    assert.ok(calculados.includes('2027-03-25') && calculados.includes('2027-03-26'));
    // Fijos (num. 1 y no listados en el num. 2): 1-ene, 1-may (sábado), 20-jul, 7-ago (sábado) (sábado).
    for (const fijo of ['2027-01-01', '2027-05-01', '2027-07-20', '2027-08-07', '2027-12-08', '2027-12-25']) {
      assert.ok(calculados.includes(fijo), fijo);
    }
    // Trasladables (num. 2): 6-ene → 11-ene, 19-mar → 22-mar, 29-jun → 5-jul, 15-ago (domingo) → 16-ago,
    // → (ya es lunes) →; Ascensión, Corpus Christi y Sagrado Corazón.
    const trasladados = ['2027-01-11', '2027-03-22', '2027-07-05', '2027-08-16', '2027-10-18', '2027-11-01', '2027-11-15', '2027-05-10', '2027-05-31', '2027-06-07'];
    for (const fecha of trasladados) {
      assert.ok(calculados.includes(fecha), fecha);
      assert.ok(lunes(fecha), `${fecha} es lunes`);
    }
    // Las fiestas móviles se cuentan desde la Pascua: +39, +60 y +68 días, y después al lunes.
    assert.equal(domingoDePascua(2027), '2027-03-28');
  });

  it('fuera de la vigencia de la ley o del calendario gregoriano no inventa nada', () => {
    assert.throws(() => festivosColombiaDelAnio(1983), RangeError);
    assert.throws(() => festivosColombiaDelAnio(2027.5), RangeError);
    assert.throws(() => domingoDePascua(1500), RangeError);
  });

  it('la lista conserva su forma: un conjunto de AAAA-MM-DD en orden', () => {
    const fechas = [...FESTIVOS_NACIONALES];
    assert.ok(fechas.every(fecha => /^\d{4}-\d{2}-\d{2}$/.test(fecha)));
    assert.deepEqual(fechas, [...fechas].sort(), 'en orden');
    assert.equal(new Set(fechas).size, fechas.length, 'sin repetidos');
  });
});

describe('festivos de 2027 · los usan los controles, las campañas y el calendario de la IA', () => {
  it('un control que cae en festivo de 2027 se mueve al siguiente día hábil', () => {
    // Lunes 1-mar-2027 + 21 días = lunes 22-mar-2027, San José trasladado.
    const [sanJose] = calcularTareas(new Date('2027-03-01T15:00:00-05:00'), [hito({ diasDesdeServicio: 21 })]);
    assert.equal(esHabil(new Date('2027-03-22T12:00:00-05:00')), false, 'el 22-mar-2027 es festivo');
    assert.equal(fechaBogota(sanJose!.objetivoEn), '2027-03-23');
    // Jueves 4-mar-2027 + 21 = Jueves Santo; el viernes también es festivo: el control cae el sábado 27.
    const [santo] = calcularTareas(new Date('2027-03-04T15:00:00-05:00'), [hito({ diasDesdeServicio: 21 })]);
    assert.equal(fechaBogota(santo!.objetivoEn), '2027-03-27');
    assert.equal(diaSemanaBogota(santo!.objetivoEn), 6);
    assert.ok(esHabil(siguienteHabil(new Date('2027-12-25T12:00:00-05:00'))));
  });

  it('el seguimiento de los días 1-3 no se corre aunque caiga en festivo de 2027', () => {
    // Viernes 8-ene-2027: el día 3 es el lunes 11, Reyes trasladado.
    const [dia3] = calcularTareas(new Date('2027-01-08T15:00:00-05:00'), [
      hito({ tipo: 'seguimiento', diasDesdeServicio: 3, ventanaDias: 0 }),
    ]);
    assert.equal(fechaBogota(dia3!.objetivoEn), '2027-01-11');
    assert.equal(esHabil(dia3!.objetivoEn), false);
  });

  it('las campañas salen en 2027 los días hábiles y no en sus festivos', () => {
    assert.equal(FESTIVOS_CONOCIDOS_HASTA, '2100-12-25');
    assert.equal(fueraDeVentana(new Date('2027-01-04T10:00:00-05:00')), null, 'lunes 4-ene-2027');
    assert.match(fueraDeVentana(new Date('2027-01-11T10:00:00-05:00')) ?? '', /festivo/);
    // en 2028 siguen saliendo los días hábiles y no los festivos (antes se detenían tras -2027).
    assert.equal(fueraDeVentana(new Date('2028-01-04T10:00:00-05:00')), null, 'martes 4-ene-2028');
    assert.match(fueraDeVentana(new Date('2028-01-10T10:00:00-05:00')) ?? '', /festivo/, 'Reyes 2028 (lunes 10-ene)');
  });

  it('el calendario de la IA ofrece enero de 2027 y respeta sus festivos', () => {
    const motor = new MotorAgendaIa({
      ajustes: { activo: true, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 21 },
      horario: [1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: true, inicio: '08:00', fin: '17:00' })),
      bloqueos: [],
      ocupados: [],
      ahora: new Date('2026-12-28T12:00:00Z'),
      festivos: FESTIVOS_NACIONALES,
    });
    assert.equal(motor.festivosConocidosHasta, '2100-12-25');
    assert.equal(motor.evaluar(new Date(b('2027-01-04', '10:00'))).motivo, null);
    assert.equal(motor.evaluar(new Date(b('2027-01-11', '10:00'))).motivo, 'festivo');
  });
});

describe('PAIS_FESTIVOS: elegir la tabla de festivos', () => {
  it('sin valor es Colombia; «ninguno» o un país sin tabla no da festivos', () => {
    assert.equal(paisDeFestivos(undefined), 'CO');
    assert.equal(paisDeFestivos(' co '), 'CO');
    assert.equal(paisDeFestivos('ninguno'), '');
    assert.equal(paisDeFestivos('ZZ'), '');
    assert.deepEqual(festivosDelPais('ninguno', 2026, 2030), []);
    assert.deepEqual(festivosDelPais('ZZ', 2026, 2030), []);
  });

  it('CO da la misma lista que festivosColombiaDelAnio, año por año', () => {
    assert.deepEqual(festivosDelPais('CO', 2026, 2027), [...festivosColombiaDelAnio(2026), ...festivosColombiaDelAnio(2027)]);
    assert.equal(nombreDelFestivo('2027-12-25', 'CO'), 'Navidad');
    assert.equal(nombreDelFestivo('2027-12-25', 'ninguno'), null);
  });
});
