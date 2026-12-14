/**
 * R11c · F2 (verificación en vivo R11b, y): «desde que me hicieron el servicio me ha estado doliendo un
 * montón el abdomen» y «la herida del servicio está muy roja y caliente y tengo escalofríos» no pasaban a nadie ni recibían
 * la línea de urgencias; en una corrida hasta le ofrecieron agendar. El motor no los reconocía como salud y el modelo los
 * marcaba como sensibles (`anotar_para_equipo`, motivo `especializado`), pero esa marca solo dejaba una nota.
 *
 * Arreglo de diseño: una marca especializada del modelo escala (pasa al equipo especializado, con la línea de urgencias como cuando
 * lo detecta el motor), y el detector del motor reconoce las formas que faltaban, como red que solo escala.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { hablaDeTemaSensible } from '../src/motor/senales';
import { aplicarRedaccionModelo, decidir } from '../src/turnos/decidir';
import { FLAG_MARCA_NEGOCIO_DEL_MODELO, hablaDeUnaAlerta } from '../src/turnos/horario';
import { correr, leido, type SalidaPaso } from './apoyo-agenda';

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

const D03 = 'desde que me hicieron el servicio me ha estado doliendo un montón el abdomen y no se me quita';
const D06 = 'la herida del servicio está muy roja y caliente y tengo escalofríos';

/** Lo que escribió el modelo en R11b (D03, conv. 540): sin traspaso, «ya dejé tu caso anotado» y la oferta de agendar. */
const DEL_MODELO_D03 =
  'Siento mucho que estés con ese dolor, entiendo que debe ser incómodo y preocupante.\n\nEse tipo de molestia después de un plan integral la debe revisar el profesional, así que ya dejé tu caso anotado para que el equipo lo vea y te oriente.\n\nMientras tanto, ¿quieres que te ayude a apartar una cita para que te valoren?';

const anotar = (motivo: string, resumen: string, content: string | null = null): RespuestaModelo => ({
  mensaje: { role: 'assistant', content, tool_calls: [{ id: 'a1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo, resumen }) } }] } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});
/** Un modelo que anota con `motivo` en el primer mensaje del turno y luego escribe `texto` (como en R11b). */
const modeloQueAnota = (motivo: string, texto: string) => (m: MensajeModelo[]): RespuestaModelo =>
  m.at(-1)?.role === 'tool' ? { mensaje: { role: 'assistant', content: texto }, tokensEntrada: 1, tokensSalida: 1 } : anotar(motivo, 'Refiere una molestia tras un servicio.');

const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();

// ─── El detector del motor (red que solo escala) ────────────────────────────────────────────────────────────────────

describe('R11c · F2: el motor reconoce como salud las formas que faltaban', () => {
  it('D03, D06 y sus variantes (con faltas, sin tildes, en otro orden)', () => {
    for (const t of [
      D03,
      D06,
      'desde que me hicieron el servicio me ha estado doliendo un monton el abdomen y no se me quita',
      'la herida del servicio esta muy roja y caliente y tengo escalofrios',
      'me han estado doliendo los puntos desde la operacion',
      'me ha venido doliendo la frente desde el plan premium',
      'me ha dolido mucho desdel servicio',
      'despues del plan premium me ha estado doliendo la cabeza',
      'desdel servicio tengo malestar y escalofrios',
      'tengo escalofrios desde ayer',
      'la zona esta caliente y roja',
      'la herida supura',
      'la herida esta supurando un liquido',
      'me esta saliendo pus por los puntos',
      'la cicatriz bota pus',
      'tengo fiebre desdel servicio',
      'calentura despues de la operacion',
      'me siento muy mal desde la operacion',
    ]) assert.equal(hablaDeTemaSensible(t), true, t);
  });

  it('negativo: lo que no es un síntoma propio no pasa al equipo especializado', () => {
    for (const t of [
      'quiero hacerme el servicio, cuanto cuesta',
      'me han estado escribiendo de otro negocio',
      'quiero el labial rojo y el vestido',
      'tengo frio en la sala de espera',
      'me dan escalofrios de pensar en las agujas',
      'me siento muy mal con el resultado de el otro negocio',
      'el cafe estaba caliente y rojo el vaso',
    ]) assert.equal(hablaDeTemaSensible(t), false, t);
  });

  it('el síntoma de la línea de urgencias reconoce «dolido» (me ha dolido)', () => {
    assert.equal(hablaDeUnaAlerta('me ha dolido mucho desdel servicio'), true);
    assert.equal(hablaDeUnaAlerta('me ha dolido la cabeza de tanto pensar en la cita'), true);
  });
});

// ─── La marca especializada del modelo escala ─────────────────────────────────────────────────────────────────────────────

describe('R11c · F2: una marca especializada del modelo pasa al equipo especializado (aplicarRedaccionModelo)', () => {
  /** Un texto que el motor no ve como salud y sí tiene un síntoma. */
  const SIN_MOTOR = 'despues del servicio el abdomen quedo durisimo y con bolitas';

  it('el motor no lo ve: la marca del modelo lo pasa, sin la oferta de agendar y con urgencias fuera de horario', () => {
    const d = decidir(SIN_MOTOR, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    assert.equal(d.escalar, false, 'premisa: el motor no lo pasa');
    const r = aplicarRedaccionModelo(d, { texto: DEL_MODELO_D03, escalar: false, marcar: true, motivo: 'especializado', nota: 'Refiere dolor.', flags: ['llm', FLAG_MARCA_NEGOCIO_DEL_MODELO] }, false, false, SIN_MOTOR);
    assert.equal(r.escalar, true);
    assert.equal(r.marca, false);
    assert.equal(r.motivo, 'especializado');
    assert.ok(r.flags.includes('escalado_tema_sensible'), r.flags.join(','));
    assert.equal(r.siguiente.estado, 'escalada');
    assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
    assert.doesNotMatch(r.respuesta ?? '', /apartar una cita|agendar/i, r.respuesta ?? '');
    assert.equal(r.nota, 'Refiere dolor.');
  });

  it('sin un síntoma que el código reconozca, con duda (`sensible:otro`), la línea sale igual', () => {
    const t = 'desdel servicio no estoy bien, el abdomen esta durisimo';
    const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    assert.equal(d.escalar, false, 'premisa: el motor no lo pasa');
    const r = aplicarRedaccionModelo(d, { texto: 'Eso lo debe revisar el equipo especializado; una persona te escribe por este chat el martes desde las 8:00 a. m.', escalar: false, marcar: true, motivo: 'especializado', flags: ['llm', FLAG_MARCA_NEGOCIO_DEL_MODELO] }, false, false, t);
    assert.equal(r.escalar, true);
    assert.ok(r.flags.includes('sensible:otro'), r.flags.join(','));
    assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
  });

  it('negativo: una marca que no es negocio (agendar, precio, otro) sigue siendo solo una marca', () => {
    const t = 'quiero hacerme el servicio, cuanto cuesta';
    const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    for (const motivo of ['agendar', 'precio', 'otro']) {
      const r = aplicarRedaccionModelo(d, { texto: 'La asesoría cuesta $300.000.', escalar: false, marcar: true, motivo, flags: ['llm'] }, false, false, t);
      assert.equal(r.escalar, false, motivo);
      assert.equal(r.marca, true, motivo);
      assert.doesNotMatch(r.respuesta ?? '', /urgencias/, motivo);
    }
  });

  it('negativo: con el cerebro con herramientas, su traspaso lo decide él', () => {
    const d = decidir(SIN_MOTOR, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    const r = aplicarRedaccionModelo(d, { texto: 'Te cuento.', escalar: false, marcar: true, motivo: 'especializado', flags: ['cerebro:herramientas', FLAG_MARCA_NEGOCIO_DEL_MODELO] }, false, false, SIN_MOTOR);
    assert.equal(r.escalar, false);
  });
});

// ─── En la conversación ─────────────────────────────────────────────────────────────────────────────────────────────

describe('R11c · F2 en la conversación (camino actual, modelo falso)', () => {
  const fueraDeHorario = { antes: () => { relojAgenda.ahora = () => SABADO_NOCHE; } };

  for (const t of [D03, D06]) {
    it(`fuera de horario: «${t}» pasa al equipo especializado con «acude a urgencias» y sin ofrecer agendar`, async () => {
      const { salidas, m } = await correr([{ texto: t }], { ...fueraDeHorario, modeloCompleto: modeloQueAnota('especializado', DEL_MODELO_D03) });
      try {
        const s = salidas[0]!;
        assert.equal(s.estado, 'escalado', s.flags.join(','));
        assert.ok(etiquetas(s).includes('consulta-negocio'), etiquetas(s).join(','));
        assert.match(leido(s), /acude a urgencias/, leido(s));
        assert.doesNotMatch(leido(s), /apartar una cita/, leido(s));
      } finally {
        await m.cerrar();
      }
    });
  }

  it('el motor no lo ve y el modelo lo anota como de salud: pasa al equipo especializado (fuera de horario, con urgencias)', async () => {
    const t = 'despues del servicio el abdomen quedo durisimo y con bolitas';
    const { salidas, m } = await correr([{ texto: t }], { ...fueraDeHorario, modeloCompleto: modeloQueAnota('especializado', DEL_MODELO_D03) });
    try {
      const s = salidas[0]!;
      assert.equal(s.estado, 'escalado', s.flags.join(','));
      assert.ok(s.flags.includes(FLAG_MARCA_NEGOCIO_DEL_MODELO), s.flags.join(','));
      assert.ok(etiquetas(s).includes('consulta-negocio'), etiquetas(s).join(','));
      assert.match(leido(s), /acude a urgencias/, leido(s));
      assert.doesNotMatch(leido(s), /apartar una cita/, leido(s));
      assert.ok(s.equipo.length > 0 || s.abrir > 0, 'pasa a una persona (equipo o «open»)');
    } finally {
      await m.cerrar();
    }
  });

  it('en horario: la marca especializada con un síntoma pasa y lleva la línea de urgencias de siempre', async () => {
    const t = 'la herida no cierra';
    const { salidas, m } = await correr([{ texto: t }], { modeloCompleto: modeloQueAnota('especializado', 'Eso lo tiene que revisar el profesional; ya dejé tu caso anotado para que el equipo te oriente.') });
    try {
      const s = salidas[0]!;
      assert.equal(s.estado, 'escalado', s.flags.join(','));
      assert.match(leido(s), /Si tienes un síntoma fuerte o que empeora, acude a urgencias\./, leido(s));
    } finally {
      await m.cerrar();
    }
  });

  it('negativo: la marca «agendar» del modelo no pasa a nadie ni manda a urgencias', async () => {
    const { salidas, m } = await correr([{ texto: 'quiero hacerme el servicio, cuanto cuesta' }], { modeloCompleto: modeloQueAnota('agendar', 'La asesoría cuesta $300.000 y se abona al servicio. ¿Te ayudo a agendarla?') });
    try {
      const s = salidas[0]!;
      assert.notEqual(s.estado, 'escalado', s.flags.join(','));
      assert.doesNotMatch(leido(s), /urgencias/, leido(s));
      assert.ok(!etiquetas(s).includes('consulta-negocio'), etiquetas(s).join(','));
    } finally {
      await m.cerrar();
    }
  });
});
