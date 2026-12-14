/**
 * R11c · F3 (verificación en vivo R11b,; igual en producción): «hace 5 días me operaron con ustedes» pasó
 * al equipo especializado y, un minuto después, «la herida me está doliendo cada vez más y está muy roja y caliente» quedó sin
 * respuesta hasta el martes (`atendida_por_personas`). Nunca silencio ante un síntoma: en una conversación ya pasada a
 * personas, mientras ninguna asesora tomó el control, un síntoma recibe al momento la línea de urgencias, una urgencia «ve
 * a urgencias o llama al 123» y el riesgo vital el 123 y la Línea 106; el equipo recibe la nota. Con la continuidad tras el
 * traspaso (AGENTE_INFO_TRAS_TRASPASO) encendida o apagada. Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { TEXTO_RIESGO_VITAL, TEXTO_EMERGENCIA } from '../src/motor/reglas';
import { FLAG_URGENCIAS_TRAS_TRASPASO, riesgoTrasTraspaso } from '../src/turnos/acuse-traspaso';
import { TEXTO_URGENCIAS_FUERA_DE_HORARIO } from '../src/turnos/horario';
import { correr, leido, type SalidaPaso } from './apoyo-agenda';
import type { Montaje } from './e-buf-escenario';

/** Domingo, 6:24 a. m. de la ciudad del negocio (como D05 en R11b): la próxima atención por chat es el martes (lunes festivo). */
const DOMINGO = new Date('2026-11-15T11:24:00Z');

const PRIMERO = 'buenas noches, hace 5 días me operaron con ustedes';
const SINTOMA = 'la herida me está doliendo cada vez más y está muy roja y caliente';

describe('R11c · F3: qué cuenta tras el traspaso (red que solo escala)', () => {
  it('un síntoma, con faltas y sin tildes', () => {
    for (const t of [
      SINTOMA,
      'la herida me esta doliendo cada vez mas y esta muy roja y caliente',
      'tengo fiebre y escalofrios',
      'me sigue sangrando la herida',
      'ahora se me hincho mucho la cara',
      'la herida no cierra',
      'me supura un liquido amarillo',
      'me duele muchisimo',
    ]) assert.equal(riesgoTrasTraspaso(t), 'alerta', t);
  });

  it('una urgencia y el riesgo vital', () => {
    assert.equal(riesgoTrasTraspaso('no puedo respirar y se me cierra la garganta'), 'urgencia');
    assert.equal(riesgoTrasTraspaso('me hice servicio premium hace 2 horas y tengo el labio morado y frio'), 'urgencia');
    assert.equal(riesgoTrasTraspaso('ya no quiero vivir, me quiero matar'), 'vital');
  });

  it('negativo: lo informativo, una cortesía, «urgente» sin nada del cuerpo o una pregunta general no van a urgencias', () => {
    for (const t of ['dónde quedan?', 'ok gracias', 'es urgente, necesito que me escriban ya', '¿el servicio duele?', 'cuanto vale la asesoria', 'a que hora abren el martes?', '¿la herida queda con cicatriz?']) {
      assert.equal(riesgoTrasTraspaso(t), null, t);
    }
  });
});

describe('R11c · F3 en la conversación: tras el traspaso, un síntoma no queda en silencio', () => {
  const LECTURA = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' } };
  type Opciones = NonNullable<Parameters<typeof correr>[1]>;
  /** Tras el traspaso, Chatwoot dice lo que pasó en la conversación (`despues`); antes, la conversación del bot. */
  const opciones = (o: { extra?: Record<string, unknown>; despues?: Record<string, unknown>; enHorario?: boolean } = {}): Opciones => {
    let mm: Montaje | null = null;
    const releer = () =>
      mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [], ...(o.despues ?? {}) } : { estado: 'pending', asignada: null, recientes: [] };
    return {
      extra: { ...LECTURA, ...(o.extra ?? {}) },
      leerMensajes: async () => [],
      releer: releer as never,
      antes: async (x: Montaje) => {
        mm = x;
        if (!o.enHorario) relojAgenda.ahora = () => DOMINGO;
      },
    };
  };
  const tras = async (segundo: string, o: Parameters<typeof opciones>[0] = {}, primero = PRIMERO): Promise<SalidaPaso> => {
    const { salidas, m } = await correr([{ texto: primero }, { texto: segundo, estadoChatwoot: 'open' }], opciones(o));
    try {
      assert.equal(salidas[0]!.estado, 'escalado', salidas[0]!.flags.join(','));
      return salidas[1]!;
    } finally {
      await m.cerrar();
    }
  };

  for (const info of [false, true]) {
    it(`D05 fuera de horario (continuidad ${info ? 'encendida' : 'apagada'}): la línea de urgencias al momento y la nota al equipo`, async () => {
      const s = await tras(SINTOMA, { extra: { infoTrasTraspaso: info } });
      assert.match(leido(s), /acude a urgencias/, `${leido(s)} | ${s.flags.join(',')}`);
      assert.ok(leido(s).includes(TEXTO_URGENCIAS_FUERA_DE_HORARIO), leido(s));
      assert.ok(s.flags.includes(FLAG_URGENCIAS_TRAS_TRASPASO), s.flags.join(','));
      assert.ok(s.notas.some((n) => /síntoma/i.test(n)), s.notas.join(' | '));
      assert.ok(s.etiquetas.flat().includes('consulta-negocio'), s.etiquetas.flat().join(','));
      // Ya la tiene el equipo: no se reasigna ni se reabre.
      assert.equal(s.equipo.length, 0);
      assert.equal(s.abrir, 0);
    });
  }

  it('en horario, también: la línea de urgencias de siempre (sin anunciar que una persona del equipo especializado le responde)', async () => {
    const s = await tras(SINTOMA, { enHorario: true });
    assert.match(leido(s), /Si tienes un síntoma fuerte o que empeora, acude a urgencias\./, leido(s));
    // el traspaso es interno: ya no se le dice que una persona del equipo especializado le responde.
    assert.doesNotMatch(leido(s), /una persona del equipo|te responde|te escrib/i, leido(s));
  });

  it('una urgencia tras el traspaso: «ve a urgencias o llama al 123»', async () => {
    const s = await tras('no puedo respirar bien y se me esta cerrando la garganta');
    assert.ok(leido(s).includes(TEXTO_EMERGENCIA.split('\n')[0]!), leido(s));
    assert.equal(s.motivo, 'urgencia_grave');
  });

  it('el riesgo vital tras el traspaso: el 123 y la Línea 106 (antes, solo la nota)', async () => {
    const s = await tras('ya no quiero vivir, me quiero matar');
    assert.equal(leido(s), TEXTO_RIESGO_VITAL);
    assert.equal(s.motivo, 'riesgo_vital');
    assert.ok(s.etiquetas.flat().includes('riesgo-vital'), s.etiquetas.flat().join(','));
  });

  it('cada síntoma nuevo recibe la línea (nunca silencio), y una cortesía después no la repite', async () => {
    const { salidas, m } = await correr(
      [{ texto: PRIMERO }, { texto: SINTOMA, estadoChatwoot: 'open' }, { texto: 'ok gracias', estadoChatwoot: 'open' }, { texto: 'ahora tengo fiebre y escalofrios', estadoChatwoot: 'open' }],
      opciones(),
    );
    try {
      assert.match(leido(salidas[1]!), /acude a urgencias/);
      assert.equal(leido(salidas[2]!), '');
      assert.match(leido(salidas[3]!), /acude a urgencias/);
    } finally {
      await m.cerrar();
    }
  });

  it('negativo: una asesora ya le escribió (tomó el control): el agente calla, como siempre', async () => {
    const escribio = { recientes: [{ id: '80000', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '5' }] };
    const s = await tras(SINTOMA, { despues: escribio });
    assert.equal(leido(s), '');
  });

  it('negativo: asignada a una persona (señal «asigna»): calla', async () => {
    const s = await tras(SINTOMA, { despues: { asignada: { tipo: 'User', id: '5' } } });
    assert.equal(leido(s), '');
  });

  it('negativo: una pregunta informativa o una cortesía tras el traspaso no recibe la línea de urgencias', async () => {
    for (const t of ['ok gracias', 'a que hora abren el martes?']) {
      const s = await tras(t);
      assert.doesNotMatch(leido(s), /urgencias/, `${t}: ${leido(s)}`);
      assert.ok(!s.flags.includes(FLAG_URGENCIAS_TRAS_TRASPASO), t);
    }
  });

  it('negativo: «es urgente» sin nada del cuerpo, tras un traspaso por otro motivo, no manda a urgencias', async () => {
    const s = await tras('es urgente, necesito que me escriban ya', {}, 'quiero hablar con una asesora');
    assert.doesNotMatch(leido(s), /urgencias/, leido(s));
  });
});
