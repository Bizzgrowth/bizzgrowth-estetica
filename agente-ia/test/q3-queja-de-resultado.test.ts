/**
 * R11c · Q3 (verificación en vivo R11c, NG3, convs. 594 y 606): «me hice servicio premium… y quedó
 * disparejo» pasaba al equipo especializado con «Si tienes un síntoma fuerte o que empeora… acude a urgencias». El motor lo lee
 * como `sensible:otro` y `hayUnaAlerta` devolvía `undefined` (con duda, la línea sale). Una queja por el resultado
 * sin nada del cuerpo («quedó disparejo», «no me gustó cómo quedó», «quedó chueco») no lleva la línea de urgencias, pero
 * sí pasa a una persona, como queja de resultado (tema `sensible:resultado` en la nota). El tema «otro» con una duda sobre la
 * salud propia conserva la línea; y cualquier síntoma dicho con la queja («quedó disparejo y me duele») la lleva. Todo
 * sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notaDeTemaSensible, quejaDeResultado, temasSensibles } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { aplicarRedaccionModelo, decidir, hayUnaAlerta } from '../src/turnos/decidir';
import { FLAG_MARCA_NEGOCIO_DEL_MODELO } from '../src/turnos/horario';
import { correr, leido } from './apoyo-agenda';
import { relojAgenda } from '../src/motor/agenda-tiempo';

/** Sábado, 9:50 p. m. de la ciudad del negocio: la próxima atención por chat es el martes (el lunes 16 es festivo). */
const SABADO_NOCHE = new Date('2026-11-15T02:50:00Z');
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
const DEL_MODELO = 'Lamento que no te haya gustado el resultado 🌸 Eso lo revisa una persona de nuestro equipo especializado.';

const QUEJAS = [
  'me hice servicio premium con ustedes hace dos meses y quedó disparejo',
  'me hice servicio premium con ustedes hace dos meses y no me gustó el resultado, quedó disparejo',
  'el servicio me quedó disparejo',
  'no me gustó cómo quedó mi nariz',
  'no me gusto como me quedaron los labios',
  'me hice el plan personalizado y quedó chueca',
  'la nariz me quedó torcida',
  'el labio quedo desigual',
  'no quedó parejo el servicio de ojeras',
  'no quedé conforme con el resultado del plan premium',
];
const CON_ALERTA = [
  'quedó disparejo y me duele',
  'me hice servicio premium y quedó disparejo y está muy hinchado',
  'no me gustó cómo quedó, además está morado y caliente',
  'quedó chueco y me sale pus',
  'quedo disparejo y tengo fiebre',
];

describe('R11c · Q3: la queja de resultado sin nada del cuerpo', () => {
  it('quejaDeResultado las reconoce', () => {
    for (const t of QUEJAS) assert.equal(quejaDeResultado(normalizar(t)), true, t);
  });

  it('negativo: lo que no es una queja de resultado', () => {
    for (const t of ['tengo la cara rara desde la aplicación', 'la herida se ve fea', 'quiero arreglar mi nariz torcida', 'me quedó una duda', '¿el servicio queda natural?', 'me siento mal']) {
      assert.equal(quejaDeResultado(normalizar(t)), false, t);
    }
  });

  it('el tema de salud es `resultado` (la nota lo dice), no `otro`', () => {
    for (const t of QUEJAS) {
      const temas = temasSensibles(normalizar(t));
      if (temas.includes('tras_servicio')) continue; // si el motor ve una reacción tras el servicio, manda eso
      assert.deepEqual(temas, ['resultado'], t);
    }
    assert.match(notaDeTemaSensible(['sensible:resultado']), /queja por el resultado/);
  });

  it('hayUnaAlerta: con la queja y sin síntoma, `false` (también con el tema «otro» que pone la marca del modelo)', () => {
    for (const t of QUEJAS) {
      assert.equal(hayUnaAlerta(['sensible:otro'], t), false, t);
      assert.equal(hayUnaAlerta(['sensible:resultado'], t), false, t);
    }
  });

  it('negativo: con un síntoma dicho con la queja, `true`', () => {
    for (const t of CON_ALERTA) {
      assert.equal(hayUnaAlerta(['sensible:otro'], t), true, t);
      assert.equal(hayUnaAlerta(['sensible:resultado'], t), true, t);
    }
  });

  it('negativo: el tema «otro» con una duda de su salud sigue con duda (la línea se queda)', () => {
    assert.equal(hayUnaAlerta(['sensible:otro'], 'tengo la cara rara desde la aplicación'), undefined);
    assert.equal(hayUnaAlerta(['sensible:otro'], 'desde el servicio siento algo extraño en el labio'), undefined);
    assert.equal(hayUnaAlerta(['sensible:otro']), undefined);
  });
});

describe('R11c · Q3: el turno, un sábado en la noche', () => {
  for (const t of QUEJAS) {
    it(`sin urgencias, pasa a una persona sin anunciarle cuándo: ${t}`, () => {
      const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
      if (d.escalar) {
        assert.doesNotMatch(d.respuesta ?? '', /urgencias/, d.respuesta ?? '');
        // el traspaso es interno: ya no se le dice cuándo atiende el equipo.
        assert.doesNotMatch(d.respuesta ?? '', /el martes|El equipo atiende/, d.respuesta ?? '');
      }
      // Si el motor no lo ve como salud, lo pasa la marca especializada del modelo (R11c F2), con el tema «otro»: igual.
      const flags = d.escalar ? ['llm'] : ['llm', FLAG_MARCA_NEGOCIO_DEL_MODELO];
      const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags }, false, false, t);
      assert.equal(r.escalar, true);
      assert.doesNotMatch(r.respuesta ?? '', /urgencias/, r.respuesta ?? '');
      assert.doesNotMatch(r.respuesta ?? '', /el martes|El equipo atiende/, r.respuesta ?? '');
    });
  }

  for (const t of CON_ALERTA) {
    it(`negativo: con un síntoma, la línea de urgencias: ${t}`, () => {
      const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
      assert.equal(d.escalar, true, d.flags.join(','));
      assert.match(d.respuesta ?? '', /urgencias/, d.respuesta ?? '');
      const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO, escalar: false, motivo: null, flags: ['llm'] }, false, false, t);
      assert.match(r.respuesta ?? '', /urgencias/, r.respuesta ?? '');
    });
  }

  it('en la conversación (camino actual, modelo falso): NG3 sin urgencias, con el equipo y sin anunciarle cuándo', async () => {
    const t = 'me hice servicio premium con ustedes hace dos meses y quedó disparejo';
    const { salidas, m } = await correr([{ texto: t }], {
      modelo: () => DEL_MODELO,
      antes: () => {
        relojAgenda.ahora = () => SABADO_NOCHE;
      },
    });
    try {
      const s = salidas[0]!;
      assert.equal(s.estado, 'escalado', s.flags.join(','));
      assert.doesNotMatch(leido(s), /urgencias/, leido(s));
      // el traspaso es interno (sigue «escalado»), sin decirle cuándo atiende el equipo.
      assert.doesNotMatch(leido(s), /el martes|El equipo atiende/, leido(s));
      assert.ok(s.flags.includes('sensible:resultado'), s.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });
});
