import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NOMBRE_EN_PLANTILLAS_CITA, conNombreDelNegocio } from '../src/modulos/agenda/reglas-avisos-cita';
import {
  configuracionRecordatorios,
  horasDe,
  recordatoriosDeCita,
  saltaPorMadrugada,
  type EntradaRecordatorios,
} from '../src/modulos/agenda/reglas-recordatorios-cita';

// Hora del negocio: America/Bogota (UTC−5), la zona por defecto de las pruebas.
const POR_DEFECTO = configuracionRecordatorios({});
const inicio = new Date('2026-12-19T15:00:00.000Z'); // viernes 19 de diciembre, 10:00 a. m.
const ahora = new Date('2026-12-15T15:00:00.000Z');

function entrada(cambios: Partial<EntradaRecordatorios> = {}): EntradaRecordatorios {
  return {
    inicio, tipoCita: 'asesoria', estadoCita: 'propuesta', esDemo: false, confirmo: false, pidioCambio: false,
    encendido: true, ahora, registrados: [], ...cambios,
  };
}

describe('recordatorios de cita · configuración', () => {
  it('sin variables: 48, 24 y 3 h, solo asesorías', () => {
    assert.deepEqual(POR_DEFECTO.recordatorios.map(r => [r.tipo, r.horasAntes]), [['recordatorio_1', 48], ['recordatorio_2', 24], ['recordatorio_3', 3]]);
    assert.deepEqual(POR_DEFECTO.tiposCita, ['asesoria']);
  });

  it('«24,2»: dos recordatorios, de mayor a menor, como recordatorio_1 y recordatorio_2', () => {
    const config = configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: ' 2, 24 ', CRM_RECORDATORIO_TIPOS: 'asesoria,Servicio,control' });
    assert.deepEqual(config.recordatorios, [{ tipo: 'recordatorio_1', horasAntes: 24 }, { tipo: 'recordatorio_2', horasAntes: 2 }]);
    assert.equal(horasDe(config, 'recordatorio_3'), null);
    assert.deepEqual(config.tiposCita, ['asesoria', 'servicio', 'control']);
  });

  it('valores que no se entienden dejan los de siempre; más de tres horas se recortan a tres', () => {
    assert.deepEqual(configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: '24,abc' }).recordatorios.map(r => r.horasAntes), [48, 24, 3]);
    assert.deepEqual(configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: '0' }).recordatorios.map(r => r.horasAntes), [48, 24, 3]);
    assert.deepEqual(configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: '1,72,24,24,6' }).recordatorios.map(r => r.horasAntes), [72, 24, 6]);
    assert.deepEqual(configuracionRecordatorios({ CRM_RECORDATORIO_TIPOS: 'asesoria,otro' }).tiposCita, ['asesoria']);
  });
});

describe('recordatorios de cita · madrugada', () => {
  const temprano = new Date('2026-12-19T13:00:00.000Z'); // 8:00 a. m.: 3 h antes son las 5:00
  it('el último de varios se salta si su hora prevista cae antes de las 7:00', () => {
    assert.equal(saltaPorMadrugada(POR_DEFECTO, 'recordatorio_3', temprano), true);
    assert.equal(saltaPorMadrugada(POR_DEFECTO, 'recordatorio_2', temprano), false);
    assert.equal(saltaPorMadrugada(POR_DEFECTO, 'recordatorio_3', inicio), false);
  });
  it('con un solo recordatorio no se salta', () => {
    assert.equal(saltaPorMadrugada(configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: '3' }), 'recordatorio_1', temprano), false);
  });
});

describe('recordatorios de cita · lo que ve el detalle', () => {
  it('programados a su hora; el de madrugada pasa a las 7:00', () => {
    const r = recordatoriosDeCita(POR_DEFECTO, entrada({ inicio: new Date('2026-12-19T16:00:00.000Z') })); // 11:00 a. m.
    assert.equal(r.apagado, false);
    assert.deepEqual(r.items.map(i => [i.tipo, i.horasAntes, i.estado, i.programadoPara]), [
      ['recordatorio_1', 48, 'programado', '2026-12-17T16:00:00.000Z'],
      ['recordatorio_2', 24, 'programado', '2026-12-18T16:00:00.000Z'],
      ['recordatorio_3', 3, 'programado', '2026-12-19T13:00:00.000Z'],
    ]);
    const nocturna = recordatoriosDeCita(POR_DEFECTO, entrada({ inicio: new Date('2026-12-19T10:00:00.000Z') })); // 5:00 a. m.
    // 48 y 24 h antes caen a las 5:00: salen a las 7:00 de ese día; 3 h antes (2:00) no sale.
    assert.equal(nocturna.items[0]!.programadoPara, '2026-12-17T12:00:00.000Z');
    assert.equal(nocturna.items[2]!.estado, 'omitido');
    assert.equal(nocturna.items[2]!.motivo, 'madrugada');
  });

  it('lo enviado manda: enviado, respondido y fallido; los demás siguen programados', () => {
    const enviadoEn = new Date('2026-12-17T15:10:00.000Z');
    const r = recordatoriosDeCita(POR_DEFECTO, entrada({
      registrados: [
        { tipo: 'recordatorio_1', estado: 'enviado', enviadoEn, respondidoEn: new Date('2026-12-17T16:00:00.000Z') },
        { tipo: 'recordatorio_2', estado: 'fallido', enviadoEn: null, respondidoEn: null },
      ],
    }));
    assert.deepEqual(r.items.map(i => i.estado), ['respondido', 'fallido', 'programado']);
    assert.equal(r.items[0]!.programadoPara, enviadoEn.toISOString());
    const solo = recordatoriosDeCita(POR_DEFECTO, entrada({ registrados: [{ tipo: 'recordatorio_1', estado: 'enviado', enviadoEn, respondidoEn: null }] }));
    assert.equal(solo.items[0]!.estado, 'enviado');
  });

  it('con «24,2» solo hay dos filas y los tipos configurados reciben recordatorio', () => {
    const config = configuracionRecordatorios({ CRM_RECORDATORIO_HORAS: '24,2', CRM_RECORDATORIO_TIPOS: 'asesoria,servicio' });
    const r = recordatoriosDeCita(config, entrada({ tipoCita: 'servicio' }));
    assert.deepEqual(r.items.map(i => [i.tipo, i.horasAntes, i.estado]), [['recordatorio_1', 24, 'programado'], ['recordatorio_2', 2, 'programado']]);
    const control = recordatoriosDeCita(config, entrada({ tipoCita: 'control' }));
    assert.ok(control.items.every(i => i.estado === 'omitido' && i.motivo === 'tipo_sin_recordatorio'));
  });

  it('apagado, demostración, cita confirmada o pasada, «Confirmo» y «Necesito cambiarla»: omitidos con su motivo', () => {
    const motivo = (e: Partial<EntradaRecordatorios>) => recordatoriosDeCita(POR_DEFECTO, entrada(e)).items[0]!.motivo;
    const apagado = recordatoriosDeCita(POR_DEFECTO, entrada({ encendido: false }));
    assert.equal(apagado.apagado, true);
    assert.equal(apagado.items[0]!.motivo, 'apagado');
    assert.equal(motivo({ esDemo: true }), 'demostracion');
    assert.equal(motivo({ estadoCita: 'confirmada_local' }), 'cita_no_vigente');
    assert.equal(motivo({ ahora: new Date('2026-12-20T00:00:00.000Z') }), 'cita_no_vigente');
    assert.equal(motivo({ confirmo: true }), 'cliente_confirmo');
    assert.equal(motivo({ pidioCambio: true }), 'cliente_pidio_cambio');
  });
});

describe('avisos de cita · nombre del negocio', () => {
  it('el texto lleva el nombre de la cuenta en lugar del de ejemplo; sin nombre queda igual', () => {
    const texto = `Hola Ana, te recordamos tu cita en ${NOMBRE_EN_PLANTILLAS_CITA} el viernes.`;
    assert.equal(conNombreDelNegocio(texto, '  Aura   Clínica Estética '), 'Hola Ana, te recordamos tu cita en Aura Clínica Estética el viernes.');
    assert.equal(conNombreDelNegocio(texto, null), texto);
  });
});
