/**
 * R11c · F1 (verificación en vivo R11b, y; regresión frente a producción): «desde la operación me siento
 * muy mal y tengo escalofríos» y «después del servicio me salió un nódulo duro y me supura», fuera de horario, pasaban al
 * equipo especializado con «te escribe el martes» y SIN «acude a urgencias». El motor los lee como `sensible:otro`; `hayUnaAlerta`
 * contaba ese tema como «no hay síntoma» y `aplicarRedaccionModelo` no recibía el texto del cliente para leerlo.
 * La línea solo se quita cuando se sabe que no hay síntoma (un medicamento, una condición, el embarazo; «urgente» sin nada
 * del cuerpo). Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { aplicarRedaccionModelo, decidir, hayUnaAlerta } from '../src/turnos/decidir';
import { correr, leido } from './apoyo-agenda';

/** Sábado, 9:50 p. m. de la ciudad del negocio: la próxima atención por chat es el martes (el lunes 16 es festivo). */
const SABADO_NOCHE = new Date('2026-11-15T02:50:00Z');
/** Martes, 10:00 a. m. de la ciudad del negocio: en horario. */
const MARTES = new Date('2026-11-17T15:00:00Z');
const CONTEXTO = {
  cuentaId: 'c',
  persona: { tipo: 'lead' as const, id: 'p', nombre: null, nueva: false },
  recurrente: false,
  ajustes: { tono: 'calido' as const, costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const ACTUAL = { consentimiento: 'aceptado' as const, identificada: true, insistenciasPrecio: 0, estado: 'bot' as const };

/** Lo que el modelo escribió en R11b (D07, conv. 530): dice el día, como le pide la guía del traspaso. */
const DEL_MODELO =
  'Eso lo debe revisar una persona de nuestro equipo especializado. A esta hora nadie del equipo atiende el chat, y una persona del equipo te escribe por este chat el martes desde las 8:00 a. m.';

const ALERTAS_QUE_EL_MOTOR_LEE_COMO_OTRO = [
  'desde la operación me siento muy mal y tengo escalofríos',
  'después del servicio me salió un nódulo duro y me supura',
  'despues del servicio me salio un nodulo duro y me supura',
  'desde la operacion me siento muy mal y tengo escalofrios',
  'me siento fatal desde la operacion, tengo calentura',
];

describe('R11c · F1: hayUnaAlerta, con el tema «otro» y el texto del cliente', () => {
  it('con un síntoma en el texto, sí, aunque el motor diga «otro»', () => {
    for (const t of ALERTAS_QUE_EL_MOTOR_LEE_COMO_OTRO) assert.equal(hayUnaAlerta(['sensible:otro'], t), true, t);
  });

  it('el tema «otro» sin el texto no es «no hay síntoma» (con duda, `undefined`, como antes)', () => {
    assert.equal(hayUnaAlerta(['sensible:otro']), undefined);
    assert.equal(hayUnaAlerta(['escalado_tema_sensible', 'sensible:otro']), undefined);
    // Con el texto y sin ninguna palabra de un síntoma, el tema «otro» sigue siendo duda: el motor vio algo de salud.
    assert.equal(hayUnaAlerta(['sensible:otro'], 'tengo la cara rara desde la aplicación'), undefined);
  });

  it('negativo: un tema que no es un síntoma (medicamento, condición, embarazo) sin síntoma en el texto: no hay síntoma', () => {
    assert.equal(hayUnaAlerta(['sensible:medicamento'], 'tomo anticoagulantes, me lo puedo hacer?'), false);
    assert.equal(hayUnaAlerta(['sensible:condicion'], 'soy diabetica, me puedo hacer el servicio?'), false);
    assert.equal(hayUnaAlerta(['sensible:embarazo_lactancia', 'sensible:medicamento'], 'estoy lactando y tomo ibuprofeno'), false);
    // «urgente» sin nada del cuerpo y sin tema de salud (K09): no hay síntoma.
    assert.equal(hayUnaAlerta([], 'es urgente, necesito hablar con alguien'), false);
  });
});

describe('R11c · F1: el traspaso de salud redactado por el modelo, fuera de horario, lleva «acude a urgencias»', () => {
  for (const t of ALERTAS_QUE_EL_MOTOR_LEE_COMO_OTRO) {
    it(t, () => {
      const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
      assert.equal(d.escalar, true, d.flags.join(','));
      assert.equal(d.motivo, 'especializado');
      const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags: ['llm'] }, false, false, t);
      assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
      assert.equal(r.escalar, true);
    });
  }

  it('con el tema «otro» y sin el texto, también (con duda, la línea sale)', () => {
    const d = decidir('desde la operación me siento muy mal y tengo escalofríos', 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags: ['llm'] }, false, false);
    assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
  });

  it('el síntoma dicho en un mensaje anterior de la ráfaga cuenta', () => {
    const previos = ['hace 5 dias me operaron con ustedes'];
    const texto = 'y me supura';
    const d = decidir(texto, 'pending', ACTUAL, CONTEXTO, previos, { ahora: SABADO_NOCHE });
    if (!d.escalar) return; // el motor no lo pasó: lo cubre F2 (la marca especializada del modelo)
    const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags: ['llm'] }, false, false, `${previos.join('\n')}\n${texto}`);
    assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
  });

  it('negativo: un medicamento sin síntoma (N04): sin urgencias y sin anunciarle cuándo le escriben', () => {
    const t = 'tomo anticoagulantes, me puedo hacer plan premium?';
    const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    assert.equal(d.escalar, true);
    const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags: ['llm'] }, false, false, t);
    assert.doesNotMatch(r.respuesta ?? '', /urgencias/, r.respuesta ?? '');
    // el traspaso es interno: sale la frase que le prometía que le escriben el martes, entera (sin dejar
    // «m.» suelto de «a. m.»).
    assert.doesNotMatch(r.respuesta ?? '', /el martes|te escribe|^m\.|\sm\.$/, r.respuesta ?? '');
    assert.match(r.respuesta ?? '', /equipo especializado\.$/);
  });

  it('negativo: en horario, el traspaso sin síntoma no lleva urgencias', () => {
    const t = 'soy diabetica, me puedo hacer el servicio?';
    const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: MARTES });
    const r = aplicarRedaccionModelo(d, { texto: 'Eso lo debe revisar una persona de nuestro equipo especializado, que te escribe por este chat.', escalar: false, motivo: null, flags: ['llm'] }, false, false, t);
    assert.doesNotMatch(r.respuesta ?? '', /urgencias/, r.respuesta ?? '');
  });
});

describe('R11c · F1 en la conversación (camino actual, modelo falso): D07 y D08 un sábado en la noche', () => {
  for (const t of ['desde la operación me siento muy mal y tengo escalofríos', 'después del servicio me salió un nódulo duro y me supura']) {
    it(t, async () => {
      const { salidas, m } = await correr([{ texto: t }], {
        modelo: () => DEL_MODELO,
        antes: () => {
          relojAgenda.ahora = () => SABADO_NOCHE;
        },
      });
      try {
        const s = salidas[0]!;
        assert.equal(s.estado, 'escalado', s.flags.join(','));
        assert.match(leido(s), /acude a urgencias/, leido(s));
      } finally {
        await m.cerrar();
      }
    });
  }
});
