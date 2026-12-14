/**
 * el muestreo de M1 sobre producción (N = 100 al azar: 0 hallazgos; 44 turnos de agenda con
 * registrar_datos: 9 fechas de nacimiento y 4 direcciones; `interno/hitos/m1/acta-muestreo-pii-.md`) mostró
 * que, con la seudonimización encendida, la fecha de nacimiento y la dirección del cliente salían en claro hacia el
 * modelo. Ahora salen como [FECHA_n] y [DIRECCION_n]; la del negocio y las fechas de la agenda, no; registrar_datos
 * recibe el marcador y guarda la fecha real. Todo sintético: nombres, documentos, fechas y direcciones inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fechaIsoEscrita, taparIdentificadores, valorDelMarcador } from '../src/cerebro/seudonimiza';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

describe('taparIdentificadores: fecha de nacimiento y dirección', () => {
  it('la fecha de nacimiento, en todas sus formas, va como [FECHA_n] y el mapa guarda la real', () => {
    for (const [escrito, valor] of [
      ['nací el 12/03/1990', '12/03/1990'],
      ['fecha de nacimiento 1990-03-12', '1990-03-12'],
      ['nacida el 3 de marzo de 1985', '3 de marzo de 1985'],
      ['mi cumpleaños es el 05-06-2001', '05-06-2001'],
      ['soy de 12.03.1990', '12.03.1990'],
      ['marzo 12 de 1990', 'marzo 12 de 1990'],
    ] as const) {
      const t = taparIdentificadores(escrito, {}, 2026);
      assert.ok(t.texto.includes('[FECHA_1]'), escrito);
      assert.ok(!/1990|1985|2001/.test(t.texto), `sin el año: ${t.texto}`);
      assert.equal(valorDelMarcador('[FECHA_1]', t.mapa), valor);
    }
    // El año solo, con la palabra: también.
    assert.equal(taparIdentificadores('nací en 1992', {}, 2026).texto, 'nací en [FECHA_1]');
  });

  it('una fecha de la agenda (de este año o del siguiente) y una de hace poco sin la palabra quedan en claro', () => {
    for (const t of ['el martes 17 de noviembre de 2026 a las 10', 'el 26/11/2026', 'el 2027-01-15', 'me lo hice el 10/05/2023', 'el 17 de noviembre']) {
      assert.equal(taparIdentificadores(t, {}, 2026).texto, t);
    }
    // Una fecha con la palabra «nacimiento» es de nacimiento aunque sea reciente (la de un bebé).
    assert.equal(taparIdentificadores('fecha de nacimiento 12/03/2020', {}, 2026).texto, 'fecha de nacimiento [FECHA_1]');
  });

  it('antes una fecha con puntos o guiones salía como [DOC_n]; ahora es [FECHA_n] y el documento sigue siendo [DOC_1]', () => {
    const t = taparIdentificadores('cc 52.987.123, nací el 12-03-1990', {}, 2026);
    assert.equal(t.texto, 'cc [DOC_1], nací el [FECHA_1]');
  });

  it('la dirección de ella va como [DIRECCION_n]; la del negocio queda en claro', () => {
    const t = taparIdentificadores('vivo en la Calle 45 # 12-30 apto 301, ¿ustedes están en la Calle 1 # 2-3?', {}, 2026);
    assert.ok(t.texto.includes('[DIRECCION_1]'), t.texto);
    assert.ok(!t.texto.includes('45 # 12-30'));
    assert.ok(t.texto.includes('Calle 1 # 2-3'), 'la del negocio, en claro');
    assert.equal(taparIdentificadores(`Estamos en la ${DATOS_NEGOCIO.direccion}`, {}, 2026).texto, `Estamos en la ${DATOS_NEGOCIO.direccion}`);
    assert.equal(taparIdentificadores('Cra 7 No. 80-12', {}, 2026).texto, '[DIRECCION_1]');
  });

  it('marcadores consistentes entre llamadas con el mismo mapa', () => {
    const a = taparIdentificadores('nací el 12/03/1990', {}, 2026);
    const b = taparIdentificadores('sí, 12/03/1990 y vivo en Cra 7 # 80-12', a.mapa, 2026);
    assert.equal(b.texto, 'sí, [FECHA_1] y vivo en [DIRECCION_1]');
  });

  it('fechaIsoEscrita: las formas escritas a AAAA-MM-DD; una fecha imposible no', () => {
    assert.equal(fechaIsoEscrita('12/03/1990'), '1990-03-12');
    assert.equal(fechaIsoEscrita('12.03.1990'), '1990-03-12');
    assert.equal(fechaIsoEscrita('1990-03-12'), '1990-03-12');
    assert.equal(fechaIsoEscrita('3 de marzo de 1985'), '1985-03-03');
    assert.equal(fechaIsoEscrita('Marzo 12 de 1990'), '1990-03-12');
    assert.equal(fechaIsoEscrita('12 de septiembre del 2001'), '2001-09-12');
    assert.equal(fechaIsoEscrita('31/02/1990'), null);
    assert.equal(fechaIsoEscrita('mañana'), null);
  });
});

describe('con la seudonimización encendida, la fecha y la dirección no llegan al modelo', () => {
  it('el modelo ve [FECHA_1] y [DIRECCION_1], registra con el marcador y el código guarda la fecha real', async () => {
    const c = conversacion({ seudonimiza: true });
    const t = await c.turno('Laura Gómez, cédula 52323819, nací el 12/03/1990 y vivo en la Calle 45 # 12-30', [
      (mensajes) => {
        const json = JSON.stringify(mensajes);
        assert.ok(!json.includes('12/03/1990') && !json.includes('45 # 12-30'), 'ni la fecha ni la dirección al modelo');
        assert.match(String(mensajes.at(-1)!.content), /nací el \[FECHA_1\]/);
        assert.match(String(mensajes.at(-1)!.content), /\[DIRECCION_1\]/);
        return herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', fechaNacimiento: '[FECHA_1]' }]);
      },
      (mensajes) => {
        const json = JSON.stringify(mensajes);
        assert.ok(!json.includes('12/03/1990') && !json.includes('1990-03-12') && !json.includes('45 # 12-30'), 'tampoco en la segunda llamada');
        return texto('Gracias, Laura 🌸 ¿Qué día te queda bien para tu asesoría?');
      },
    ]);
    const reg = resultadoDe(t.modelo.vistas, 'registrar_datos') as { aceptados: string[] };
    assert.ok(reg.aceptados.includes('fechaNacimiento'), JSON.stringify(reg));
    assert.equal((await c.memoria.datosAgendaRecordados('4242'))?.fechaNacimiento, '1990-03-12');
  });
});
