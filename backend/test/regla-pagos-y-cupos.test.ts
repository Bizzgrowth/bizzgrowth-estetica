import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  CAMPOS_EXIGIDOS_IA,
  CLAVE_FICHA_EXIGIDO_IA,
  DATOS_AGENDAR_FIJOS,
  elementosEfectivosIa,
  faltanFicha,
  IA_POR_DEFECTO,
  MENSAJE_DATO_FIJO,
  rechazoDatoDelCupo,
  validarElementoIa,
  type FilaElementoIa,
} from '../src/comun/contratos';
import { sembrarReglasAgente, TEXTO_REGLA_PAGOS_Y_CUPOS } from '../src/chatbot/sembrar-reglas';
import { crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, hasta, migracionesDelMigrador } from './apoyo-pglite';

/**
 * La regla de pagos y cupos y la lista de «Datos para agendar» dicen lo mismo en el CRM y en el agente:
 *  · la regla bloqueada `sin_confirmar_pagos` dice que el agente aparta el espacio que ella elige y no da la cita por
 *    confirmada (la 165 la cambia solo donde sigue el texto sembrado);
 *  · los datos fijos (los obligatorios, la edad y el servicio) no se quitan ni dejan de exigirse; la
 *    negocio suma los suyos; el día y la hora los trae el cupo.
 */
const TEXTO_ANTERIOR = 'Nunca confirmas un pago ni reservas un cupo por tu cuenta. Eso lo hace siempre una persona del equipo.';

describe('165: la regla de pagos y cupos', () => {
  const abiertas: PGlite[] = [];
  after(async () => {
    for (const pg of abiertas) await pg.close();
  });

  it('dice que aparta el espacio que ella elige y que un cupo apartado no es una cita confirmada', () => {
    assert.match(TEXTO_REGLA_PAGOS_Y_CUPOS, /Nunca confirmas un pago/);
    assert.match(TEXTO_REGLA_PAGOS_Y_CUPOS, /solo apartas el espacio que la persona elige/);
    assert.match(TEXTO_REGLA_PAGOS_Y_CUPOS, /no es una cita confirmada/);
    assert.doesNotMatch(TEXTO_REGLA_PAGOS_Y_CUPOS, /reservas un cupo/);
    assert.ok(TEXTO_REGLA_PAGOS_Y_CUPOS.length <= 600, 'cabe en reglas_agente.texto');
  });


});

describe('Datos para agendar: una sola lista, la del CRM, con los fijos', () => {
  const fila = (clave: string, datos: object, activo = true, orden = 0) =>
    ({ tipo: 'dato_agendar', clave, datos: { etiqueta: null, descripcion: null, validacion: null, exigidoPara: null, ...datos }, activo, orden }) as FilaElementoIa<'dato_agendar'>;

  it('por defecto son los fijos, sin día ni hora, y son los que exige el agente', () => {
    assert.deepEqual(IA_POR_DEFECTO.elementos.dato_agendar.map(d => d.clave), [...DATOS_AGENDAR_FIJOS]);
    assert.deepEqual(DATOS_AGENDAR_FIJOS, CAMPOS_EXIGIDOS_IA.map(c => CLAVE_FICHA_EXIGIDO_IA[c]));
    assert.ok(!DATOS_AGENDAR_FIJOS.includes('diaPreferido') && !DATOS_AGENDAR_FIJOS.includes('horaPreferida'));
  });

  it('un fijo no se quita ni deja de exigirse; su nombre sí se cambia; el día y la hora no se agregan', () => {
    const quitar = validarElementoIa('dato_agendar', 'numeroDocumento', { valor: {}, activo: false });
    assert.equal(quitar.valor, null);
    assert.deepEqual(quitar.detalles, [{ campo: 'activo', mensaje: MENSAJE_DATO_FIJO }]);
    const noExigir = validarElementoIa('dato_agendar', 'edad', { valor: { exigidoPara: { apartar: false, traspaso: true } } });
    assert.deepEqual(noExigir.detalles, [{ campo: 'exigidoPara', mensaje: MENSAJE_DATO_FIJO }]);
    const renombrar = validarElementoIa('dato_agendar', 'nombres', { valor: { etiqueta: 'Nombre completo' } });
    assert.deepEqual(renombrar.detalles, []);
    assert.equal(rechazoDatoDelCupo('dato_agendar', 'diaPreferido')?.campo, 'clave');
    assert.equal(rechazoDatoDelCupo('dato_agendar', 'horaPreferida')?.campo, 'clave');
    assert.equal(rechazoDatoDelCupo('dato_agendar', 'ciudad'), null);
    const ciudad = validarElementoIa('dato_agendar', 'ciudad', {
      valor: { etiqueta: 'Ciudad', descripcion: 'La ciudad donde vive.', validacion: { tipo: 'texto', min: 2, max: 60 }, exigidoPara: { apartar: true, traspaso: false } },
    });
    assert.deepEqual(ciudad.detalles, []);
  });

  it('la lista efectiva: los fijos siempre activos y exigidos aunque una fila vieja diga otra cosa; las filas de día y hora no cuentan; los del negocio sí', () => {
    const filas = [
      fila('edad', { exigidoPara: { apartar: false, traspaso: false } }, false, 0),
      fila('diaPreferido', { etiqueta: 'Día', descripcion: 'Día.', validacion: { tipo: 'fecha', min: null, max: null, opciones: null, mensaje: null } }, true, 1),
      fila('ciudad', { etiqueta: 'Ciudad', descripcion: 'La ciudad.', validacion: { tipo: 'texto', min: 2, max: 60, opciones: null, mensaje: null }, exigidoPara: { apartar: true, traspaso: false } }, true, 2),
    ];
    const lista = elementosEfectivosIa('dato_agendar', filas, true);
    const claves = lista.map(e => e.clave);
    assert.ok(!claves.includes('diaPreferido'));
    for (const fijo of DATOS_AGENDAR_FIJOS) assert.ok(claves.includes(fijo), fijo);
    const edad = lista.find(e => e.clave === 'edad')!;
    assert.equal(edad.activo, true);
    assert.deepEqual(edad.efectivo.exigidoPara, { apartar: true, traspaso: true });
    // Lo que el CRM manda en `faltan` de la ficha: los fijos y la ciudad (solo para apartar), nunca el día ni la hora.
    const faltan = faltanFicha(lista, {}, '2026-11-27');
    assert.deepEqual(faltan.apartar.map(f => f.campo).sort(), [...DATOS_AGENDAR_FIJOS, 'ciudad'].sort());
    assert.deepEqual(faltan.traspaso.map(f => f.campo).sort(), [...DATOS_AGENDAR_FIJOS].sort());
  });
});
