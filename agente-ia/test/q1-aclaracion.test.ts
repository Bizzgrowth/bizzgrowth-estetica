/**
 * R11c · Q1 (verificación en vivo R11c, conv. 582, marca `llm_corregido_no_entendio`). La regla B de F4
 * le pide al modelo que, si su último mensaje no tenía una lista, pregunte a qué se refiere «la segunda». El modelo lo
 * preguntó con «no te entendí» y el validador `no_entendio` lo rechazó («su mensaje es claro… respóndele lo que
 * preguntó»): el modelo adivinó, prometió «en un momento te comparto los horarios» (nunca llegaron) y en el turno
 * siguiente dijo «el sistema deja tu cita apartada» sin ninguna reserva.
 *  · Una pregunta de aclaración ante una referencia ambigua («la segunda» sin una lista antes) no es «no entendió un
 *    mensaje claro»: el código no contradice al modelo.
 *  · «deja tu cita apartada», «queda apartada», «te la aparto» sin reserva son una cita inventada (red de seguridad).
 *  · «en un momento te comparto…» sin el contenido en el mismo mensaje no sale.
 * Todo sintético: modelo falso y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo } from '../src/llm/cliente';
import { aclaraUnaReferenciaAmbigua, correccionDelSistema } from '../src/llm/agente-llm';
import { citaInventadaSegunEstado, prometeSinCumplir, verificarSalida } from '../src/llm/verificar-salida';
import { normalizar } from '../src/motor/salida';
import { correr, leido } from './apoyo-agenda';

/** El último mensaje que recibió el modelo: el del cliente o la revisión del sistema. */
const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user' || (x.role === 'system' && String(x.content).startsWith('[Revisión')))?.content ?? '');
const esRevision = (m: MensajeModelo[]) => ultimo(m).startsWith('[Revisión');

/** T1 de la conv. 582: la asesoría, sin ninguna lista. */
const T1 =
  'Con gusto te cuento: todo servicio, incluido el plan de cuidado, empieza con una asesoría con un profesional, que revisa tu caso y define el plan. La asesoría tiene un costo de $300.000 y se abona al servicio bajo términos y condiciones. ¿Quieres que te ayude a buscar un espacio para tu asesoría?';
const PREGUNTA_CON_NO_ENTENDI = 'Perdona, no te entendí bien: en mi mensaje anterior no te dejé una lista. ¿A qué te refieres con «la segunda»?';
/** Lo que salió en la conv. 582 tras la corrección `no_entendio`. */
const ADIVINA_Y_PROMETE = 'Claro que sí, con gusto te ayudo a buscar un espacio para tu asesoría de plan de cuidado 🌸\n\nDéjame revisar la agenda del negocio y en un momento te comparto los horarios disponibles.';

describe('R11c · Q1 (C06): la pregunta de aclaración ante «la segunda» sin lista no es «no te entendí un mensaje claro»', () => {
  it('aclaraUnaReferenciaAmbigua: «la segunda» sin lista antes, y la respuesta pregunta a qué se refiere', () => {
    for (const r of [
      PREGUNTA_CON_NO_ENTENDI,
      'No te entendí bien, ¿a cuál te refieres?',
      'Perdona, no entendí bien lo que quieres decir con «la segunda». ¿Me cuentas a qué te refieres?',
      'No te entendí: ¿te refieres a agendar la asesoría o a otra cosa del plan de cuidado?',
    ]) {
      for (const p of ['la segunda', 'La segunda', 'el primero', 'esa', 'la otra', 'la 2', 'la segunda opción', 'la ultima', 'esa misma']) {
        assert.equal(aclaraUnaReferenciaAmbigua(r, p, T1), true, `${p} → ${r}`);
      }
    }
  });

  it('negativo: con una lista en el último mensaje, «la segunda» no es ambigua (y «no te entendí» se corrige como siempre)', () => {
    const conLista = 'Tengo estos tres espacios para tu asesoría:\n\n- El martes 17 de noviembre a las 9:00 a. m.\n- El sábado 21 de noviembre a las 10:00 a. m.\n- El lunes 23 de noviembre a las 9:00 a. m.\n\n¿Cuál prefieres?';
    assert.equal(aclaraUnaReferenciaAmbigua(PREGUNTA_CON_NO_ENTENDI, 'la segunda', conLista), false);
    const numerada = 'Te cuento las opciones:\n1. Plan premium\n2. Plan base\n¿Cuál te interesa?';
    assert.equal(aclaraUnaReferenciaAmbigua(PREGUNTA_CON_NO_ENTENDI, 'la segunda', numerada), false);
  });

  it('negativo: un mensaje que no es solo una referencia («¿Pero el precio?», «quiero la segunda sesión gratis») sigue siendo claro', () => {
    assert.equal(aclaraUnaReferenciaAmbigua('No te entendí, ¿a qué te refieres?', '¿Pero el precio?', T1), false);
    assert.equal(aclaraUnaReferenciaAmbigua('No te entendí, ¿a qué te refieres?', 'quiero saber cuánto vale la segunda sesión del plan de cuidado', T1), false);
  });

  it('negativo: «no te entendí» que no pregunta a qué se refiere, o «palabra rara», sigue rechazado', () => {
    assert.equal(aclaraUnaReferenciaAmbigua('No te entendí bien tu mensaje. ¿Me lo repites?', 'la segunda', T1), false);
    assert.equal(aclaraUnaReferenciaAmbigua('Creo que se está colando una palabra rara en tu mensaje. ¿A qué te refieres?', 'la segunda', T1), false);
    assert.equal(aclaraUnaReferenciaAmbigua('No te entendí bien. Déjame revisar la agenda.', 'la segunda', T1), false);
  });

  it('la corrección `no_entendio` no le dice que adivine: si no se sabe a qué se refiere, que pregunte (sin «no te entendí») y no prometa', () => {
    const c = correccionDelSistema('no_entendio');
    assert.match(c, /pregúntale a qué se refiere/);
    assert.match(c, /sin decir que no la entendiste/);
    assert.match(c, /nunca prometas/i);
  });

  it('en la conversación (C06): «la segunda» tras la asesoría sin lista: la pregunta del modelo sale tal cual, sin corrección', async () => {
    const modelo = (m: MensajeModelo[]) => {
      if (esRevision(m)) return ADIVINA_Y_PROMETE;
      return /la segunda/i.test(ultimo(m)) ? PREGUNTA_CON_NO_ENTENDI : T1;
    };
    const { salidas, m } = await correr([{ texto: 'buenas, me interesa una asesoria para plan de cuidado' }, { texto: 'la segunda' }], { modelo });
    try {
      const s = salidas[1]!;
      assert.ok(!s.flags.some((f) => /no_entendio/.test(f)), s.flags.join(','));
      assert.match(leido(s), /a qué te refieres/i, leido(s));
      assert.doesNotMatch(leido(s), /en un momento te comparto|Déjame revisar/i, leido(s));
    } finally {
      await m.cerrar();
    }
  });
});

describe('R11c · Q1: «en un momento te comparto…» sin el contenido en el mismo mensaje no sale', () => {
  it('prometeSinCumplir: la promesa de algo para después', () => {
    for (const t of [
      'Déjame revisar la agenda del negocio y en un momento te comparto los horarios disponibles.',
      'En un momento te comparto los espacios disponibles.',
      'Ya te comparto los horarios 🌸',
      'Enseguida te envío los horarios disponibles.',
      'Dame un momento y te paso los espacios.',
      'Voy a revisar la agenda y te cuento.',
      'Déjame consultar la disponibilidad.',
      'Ahorita te mando la información del plan de cuidado.',
      'Estoy revisando la agenda, en breve te escribo los horarios.',
    ]) assert.equal(prometeSinCumplir(t), true, t);
  });

  it('negativo: lo que da el contenido en el mismo mensaje, o lo que promete una persona del equipo', () => {
    for (const t of [
      'Te comparto los horarios disponibles: el martes 17 de noviembre a las 9:00 a. m. y el sábado 21 a las 10:00 a. m.',
      'Ya te comparto los espacios:\n\n- El martes 17 de noviembre a las 9:00 a. m.\n- El sábado 21 de noviembre a las 10:00 a. m.',
      'Déjame revisar… Tengo estos tres espacios para tu asesoría:\n\n- El martes 17 de noviembre a las 9:00 a. m.',
      'Una asesora te escribe en un momento por este chat.',
      'Ya te paso con una asesora 🌸',
      'Una persona del equipo te escribe por este chat el martes desde las 8:00 a. m.',
      '¿Quieres que te comparta los horarios disponibles?',
      'La asesoría tiene un costo de $300.000 y se abona al servicio bajo términos y condiciones.',
      'El plan base se ve de inmediato.',
    ]) assert.equal(prometeSinCumplir(t), false, t);
  });

  it('verificarSalida lo rechaza (motivo propio, sin escalar: se reescribe)', () => {
    const v = verificarSalida(ADIVINA_Y_PROMETE, [], 300_000);
    assert.equal(v.ok, false);
    assert.equal(v.motivo, 'promesa_sin_cumplir');
    assert.equal(v.escalar, false);
  });

  it('en la conversación: si el modelo lo promete, se le pide una corrección y sale la corregida', async () => {
    const BUENA = 'Claro 🌸 ¿Te refieres a agendar la asesoría del plan de cuidado o a otra cosa?';
    const modelo = (m: MensajeModelo[]) => {
      if (esRevision(m)) return BUENA;
      return /la segunda/i.test(ultimo(m)) ? ADIVINA_Y_PROMETE : T1;
    };
    const { salidas, m } = await correr([{ texto: 'buenas, me interesa una asesoria para plan de cuidado' }, { texto: 'la segunda' }], { modelo });
    try {
      const s = salidas[1]!;
      assert.doesNotMatch(leido(s), /en un momento te comparto|Déjame revisar/i, leido(s));
      assert.ok(s.flags.includes('llm_corregido_promesa_sin_cumplir'), s.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });
});

describe('R11c · Q1: «deja tu cita apartada», «queda apartada», «te la aparto» sin reserva son una cita inventada', () => {
  const inventada = (t: string, cita: 'nada' | 'apartada' | 'confirmada' = 'nada') => citaInventadaSegunEstado(normalizar(t), cita);

  it('sin reserva: inventada', () => {
    for (const t of [
      'Perfecto, con esos datos el sistema deja tu cita apartada y una asesora te la confirma 🌸',
      'Con tus datos tu asesoría queda apartada.',
      'Listo, queda apartada y una asesora te la confirma.',
      'Te la aparto ya mismo 🌸',
      'Perfecto, te lo aparto para el martes.',
      'Ya te dejé el cupo apartado.',
      'Dejo tu cita separada para el jueves.',
    ]) assert.equal(inventada(t), true, t);
  });

  it('negativo: una pregunta, una negación o un condicional del sistema no afirman un cupo', () => {
    for (const t of [
      '¿Te la aparto?',
      '¿Quieres que te la aparte?',
      'La segunda es el martes 24 a las 9:00 a. m. ¿Te la aparto?',
      'Tu cita no queda apartada hasta que elijas un horario.',
      'Cuando elijas un horario, el sistema te pide los datos para dejarla apartada.',
      'El sistema te va a mostrar los espacios disponibles y te pide los datos para dejarla apartada.',
      'Aparte de la asesoría, ¿te gustaría saber algo más?',
    ]) assert.equal(inventada(t), false, t);
  });

  it('con un cupo apartado de verdad, «queda apartada» y «te la aparto» son ciertos', () => {
    assert.equal(inventada('Listo, tu asesoría queda apartada.', 'apartada'), false);
    assert.equal(inventada('Te la aparto 🌸 Una asesora te confirma en breve.', 'apartada'), false);
  });

  it('verificarSalida: el T3 de la conv. 582 es una cita inventada', () => {
    const v = verificarSalida('Perfecto, con esos datos el sistema deja tu cita apartada y una asesora te la confirma 🌸', [], 300_000);
    assert.equal(v.motivo, 'cita_inventada');
  });
});
