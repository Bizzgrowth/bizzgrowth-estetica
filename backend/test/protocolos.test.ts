import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calcularTareas,
  clasificarCsat,
  esHabil,
  fechaBogota,
  fijarHoraBogota,
  puedeRecibirComercial,
  siguienteHabil,
  type HitoCalculable,
} from '../src/modulos/protocolos/motor-protocolos';
import { PROTOCOLOS_SEMILLA } from '../src/modulos/protocolos/protocolos-semilla';

function hito(parcial: Partial<HitoCalculable> = {}): HitoCalculable {
  return {
    hitoId: parcial.hitoId ?? 'h1',
    orden: parcial.orden ?? 1,
    nombre: parcial.nombre ?? 'Hito',
    tipo: parcial.tipo ?? 'control',
    diasDesdeServicio: parcial.diasDesdeServicio ?? 21,
    ventanaDias: parcial.ventanaDias ?? 2,
    pideFoto: parcial.pideFoto ?? false,
  };
}

describe('protocolos · el calendario se cuenta desde el servicio', () => {
  it('el control del servicio con mantenimiento cae a los 21 días', () => {
    // es jueves; +21 días =, también jueves y hábil.
    const ejecutado = new Date('2026-10-01T15:00:00-05:00');
    const [tarea] = calcularTareas(ejecutado, [hito({ diasDesdeServicio: 21 })]);
    assert.equal(fechaBogota(tarea!.objetivoEn), '2026-10-22');
  });

  it('la ventana permite negociar la fecha ±2 días', () => {
    const ejecutado = new Date('2026-10-01T15:00:00-05:00');
    const [tarea] = calcularTareas(ejecutado, [hito({ ventanaDias: 2 })]);
    assert.equal(fechaBogota(tarea!.ventanaHasta), '2026-10-24');
  });

  it('la reactivación del servicio con mantenimiento cae en el mes 4', () => {
    const ejecutado = new Date('2026-10-01T15:00:00-05:00');
    const [tarea] = calcularTareas(ejecutado, [
      hito({ tipo: 'reactivacion', diasDesdeServicio: 120 }),
    ]);
    // 120 días desde = 29-ene-2027.
    assert.equal(fechaBogota(tarea!.objetivoEn), '2027-01-29');
  });
});

describe('protocolos · días hábiles y festivos', () => {
  it('el seguimiento de los días 1-3 NO se corre por festivos ni domingos', () => {
    // «Se hace también en días no laborales». Un cliente operado el
    // viernes necesita que le pregunten el sábado y el domingo, no el lunes.
    // es sábado; día 1 = domingo 11, día 2 = lunes 12 (festivo).
    const ejecutado = new Date('2026-10-10T15:00:00-05:00');
    const tareas = calcularTareas(ejecutado, [
      hito({ tipo: 'seguimiento', diasDesdeServicio: 1, ventanaDias: 0 }),
      hito({ hitoId: 'h2', tipo: 'seguimiento', diasDesdeServicio: 2, ventanaDias: 0 }),
    ]);
    assert.equal(fechaBogota(tareas[0]!.objetivoEn), '2026-10-11');
    assert.equal(fechaBogota(tareas[1]!.objetivoEn), '2026-10-12');
    // Y se confirma que esos días efectivamente NO son hábiles: si lo fueran,
    // la prueba pasaría por casualidad y no por la regla.
    assert.equal(esHabil(tareas[0]!.objetivoEn), false, 'domingo');
    assert.equal(esHabil(tareas[1]!.objetivoEn), false, 'festivo ');
  });

  it('un control sí se mueve al siguiente día hábil', () => {
    // El control necesita el negocio abierta y al mismo profesional.
    // + 31 días = domingo, que además es festivo:
    // debe caer el martes 13.
    const ejecutado = new Date('2026-09-11T15:00:00-05:00');
    const [tarea] = calcularTareas(ejecutado, [
      hito({ tipo: 'control', diasDesdeServicio: 31 }),
    ]);
    assert.equal(fechaBogota(tarea!.objetivoEn), '2026-10-13');
    assert.ok(esHabil(tarea!.objetivoEn));
  });

  it('reconoce los festivos colombianos de la ventana del proyecto', () => {
    assert.equal(esHabil(new Date('2026-10-12T12:00:00-05:00')), false);
    assert.equal(esHabil(new Date('2026-12-25T12:00:00-05:00')), false);
    assert.equal(esHabil(new Date('2027-01-01T12:00:00-05:00')), false);
    // Un día normal sí es hábil.
    assert.equal(esHabil(new Date('2026-10-13T12:00:00-05:00')), true);
  });

  it('el sábado es hábil para el negocio: se atiende de 8 a 15', () => {
    // La ventana legal es L-V 7-19 y S 8-15, así que un sábado no se salta.
    assert.equal(esHabil(new Date('2026-10-10T12:00:00-05:00')), true);
  });

  it('nunca se queda en bucle buscando un día hábil', () => {
    const resultado = siguienteHabil(new Date('2026-12-25T12:00:00-05:00'));
    assert.ok(esHabil(resultado));
  });
});

describe('protocolos · hora de contacto en America/Bogota', () => {
  it('fija la hora local pedida, no la del servidor', () => {
    // Se comprueba con una fecha en UTC que en la zona del negocio es el día anterior: si
    // se usara la zona del proceso, el recordatorio saldría con un día de
    // diferencia.
    const momento = new Date('2026-10-02T02:00:00Z'); //  21:00 en la zona del negocio
    const fijado = fijarHoraBogota(momento, 10);
    assert.equal(fechaBogota(fijado), '2026-10-01');
    assert.equal(fijado.toISOString(), '2026-10-01T15:00:00.000Z'); // 10:00 -05:00
  });

  it('la hora de contacto es configurable, porque la decide el negocio', () => {
    // la marca como [PENDIENTE CLIENTE]: no se fija en el código.
    const ejecutado = new Date('2026-10-01T15:00:00-05:00');
    const [tarea] = calcularTareas(
      ejecutado,
      [hito({ tipo: 'seguimiento', diasDesdeServicio: 1 })],
      8,
    );
    assert.equal(tarea!.objetivoEn.toISOString(), '2026-10-02T13:00:00.000Z'); // 08:00 -05:00
  });
});

describe('protocolos · regla de NO acoso comercial', () => {
  it('con control pendiente no se le persigue', () => {
    assert.equal(puedeRecibirComercial(true, false), false);
  });

  it('sin control pendiente sí se le puede escribir', () => {
    assert.equal(puedeRecibirComercial(false, false), true);
  });

  it('solo una excepción aprobada abre la puerta', () => {
    assert.equal(puedeRecibirComercial(true, true), true);
  });
});

/**
 * CSAT según la opción por defecto de (rige desde): la
 * invitación a reseñar depende del gating operativo de y nunca de la
 * nota; 1-2 añade el contacto humano. Filtrar por estrellas es *review
 * gating*, que Google prohíbe (hallazgo de la trazabilidad).
 */
describe('protocolos · CSAT sin review gating', () => {
  const elegible = { controlAsistido: true, avancePlan: 0.8 };

  it('con el gating operativo cumplido, toda nota queda candidata a reseña', () => {
    for (const puntaje of [1, 2, 3, 4, 5]) {
      assert.equal(clasificarCsat(puntaje, elegible).candidataResena, true, `puntaje ${puntaje}`);
    }
  });

  it('sin el gating operativo, ninguna nota es candidata, ni siquiera un 5', () => {
    for (const elegibilidad of [
      { controlAsistido: false, avancePlan: 1 },
      { controlAsistido: true, avancePlan: 0.69 },
      { controlAsistido: true, avancePlan: null },
    ]) {
      for (const puntaje of [1, 2, 3, 4, 5]) {
        assert.equal(clasificarCsat(puntaje, elegibilidad).candidataResena, false, JSON.stringify({ puntaje, elegibilidad }));
      }
    }
  });

  it('una nota de 1-2 abre además la recuperación humana; no sustituye la invitación', () => {
    for (const puntaje of [1, 2]) {
      const resultado = clasificarCsat(puntaje, elegible);
      assert.equal(resultado.requiereRecuperacion, true, `puntaje ${puntaje}`);
      assert.equal(resultado.candidataResena, true, `puntaje ${puntaje}`);
    }
    for (const puntaje of [3, 4, 5]) {
      assert.equal(clasificarCsat(puntaje, elegible).requiereRecuperacion, false, `puntaje ${puntaje}`);
    }
  });

  it('el umbral de avance es 70 % por defecto y solo se mueve entre 70 y 80 %', () => {
    assert.equal(clasificarCsat(5, { controlAsistido: true, avancePlan: 0.7 }).candidataResena, true);
    assert.equal(clasificarCsat(5, { controlAsistido: true, avancePlan: 0.75 }, 0.8).candidataResena, false);
    assert.throws(() => clasificarCsat(5, elegible, 0.5), RangeError);
    assert.throws(() => clasificarCsat(5, elegible, 0.9), RangeError);
  });
});

describe('protocolos semilla · las cifras salen de las reglas de negocio', () => {
  it('están los cinco protocolos del backlog', () => {
    assert.equal(PROTOCOLOS_SEMILLA.length, 5);
    assert.deepEqual(
      PROTOCOLOS_SEMILLA.map(p => p.codigo).sort(),
      ['calendario_largo', 'controles', 'dos_controles', 'mantenimiento', 'renovacion'],
    );
  });

  it('todos incluyen el seguimiento de los días 1, 2 y 3', () => {
    // «al 100 % de los clientes»: ningún protocolo puede saltárselo.
    for (const protocolo of PROTOCOLOS_SEMILLA) {
      if (protocolo.codigo === 'calendario_largo') continue; // no nace de un servicio
      const dias = protocolo.hitos
        .filter(h => h.tipo === 'seguimiento')
        .map(h => h.diasDesdeServicio)
        .sort();
      assert.deepEqual(dias, [1, 2, 3], protocolo.codigo);
    }
  });

  it('el seguimiento pide foto, y esa foto la mira una persona', () => {
    const mantenimiento = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'mantenimiento');
    const seguimientos = mantenimiento!.hitos.filter(h => h.tipo === 'seguimiento');
    assert.ok(seguimientos.every(h => h.pideFoto));
  });

  it('mantenimiento: control a 21 días y reactivación al mes 4', () => {
    const mantenimiento = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'mantenimiento');
    const control = mantenimiento!.hitos.find(h => h.tipo === 'control');
    const reactivacion = mantenimiento!.hitos.find(h => h.tipo === 'reactivacion');
    assert.equal(control!.diasDesdeServicio, 21);
    assert.equal(reactivacion!.diasDesdeServicio, 120);
  });

  it('ácido: reactivación entre los meses 10 y 12', () => {
    const acido = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'renovacion');
    const reactivacion = acido!.hitos.find(h => h.tipo === 'reactivacion');
    assert.equal(reactivacion!.diasDesdeServicio, 300);
    // La ventana llega al mes 12: 300 + 60 = 360 días.
    assert.equal(reactivacion!.diasDesdeServicio + reactivacion!.ventanaDias, 360);
  });

  it('controles: seis controles y el segundo marcado como el clave', () => {
    const seisControles = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'controles');
    const controles = seisControles!.hitos.filter(h => h.tipo === 'control');
    assert.equal(controles.length, 6);
    // «la mayor cantidad de servicios adicionales se decide en el 2.º».
    assert.match(controles[1]!.guiaMensaje, /servicios\s+adicionales/u);
  });

  it('el calendario del cliente constante es el de : meses 4, 8, 12 y 16', () => {
    const calendario = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'calendario_largo');
    assert.deepEqual(
      calendario!.hitos.map(h => h.diasDesdeServicio),
      [120, 240, 360, 480],
    );
  });

  it('cada protocolo dice de dónde salen sus cifras', () => {
    // Sin la fuente no se puede reconciliar contra el documento que entregue
    // el profesional responsable.
    for (const protocolo of PROTOCOLOS_SEMILLA) {
      assert.ok(protocolo.fuente.length > 10, protocolo.codigo);
    }
  });
});
