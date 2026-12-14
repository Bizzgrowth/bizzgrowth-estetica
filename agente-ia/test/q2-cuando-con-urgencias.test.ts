/**
 * R11c · Q2 (verificación en vivo R11c, conv. 574): «me arde mucho la cara desde el plan de cuidado» un domingo
 * (lunes festivo). El modelo fue rechazado dos veces por de salud y salió el texto del motor con la línea corta («Si tienes
 * un síntoma fuerte o que empeora, acude a urgencias.»). `sinPromesaInmediata` (turnos/horario.ts) veía «urgencias» en el
 * texto y no añadía nada: el cliente no supo que nadie le escribe hasta el martes. Fuera de horario se dice SIEMPRE
 * cuándo escribe una persona; con un síntoma, además, la línea larga («no esperes a que te escribamos»). Todo sintético.
 *
 * el traspaso es interno: ya no se añade cuándo atiende el equipo («El equipo
 * atiende el chat el martes…»). Con un síntoma fuera de horario sigue la línea larga, ahora «no esperes: acude a
 * urgencias» (sin «a que te escribamos»), una sola vez. Las pruebas comprueban que el día ya no sale.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { textoPasaAPersona } from '../src/cerebro/cerebro';
import { TEXTO_ALERTA_URGENCIAS } from '../src/motor/reglas';
import { decisionUrgenciasTrasTraspaso } from '../src/turnos/acuse-traspaso';
import { aplicarRedaccionModelo, decidir } from '../src/turnos/decidir';
import { cuandoEscribeUnaPersona, sinPromesaInmediata, TEXTO_URGENCIAS_FUERA_DE_HORARIO } from '../src/turnos/horario';

/** Sábado, 9:50 p. m. de la ciudad del negocio: la próxima atención por chat es el martes (el lunes 16 es festivo). */
const SABADO_NOCHE = new Date('2026-11-15T02:50:00Z');
/** Martes, 10:00 a. m. de la ciudad del negocio: en horario. */
const MARTES = new Date('2026-11-17T15:00:00Z');
const CUANDO = cuandoEscribeUnaPersona(SABADO_NOCHE);
const EL_MARTES = /equipo atiende el chat el martes desde las 8:00 a\. m\./;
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
const veces = (t: string, r: RegExp) => (t.match(new RegExp(r.source, 'g')) ?? []).length;

describe('R11c · Q2 (V04): con la línea corta de urgencias, fuera de horario, la línea larga (sin cuándo escribe una persona)', () => {
  const CON_LINEA_CORTA = [
    // El texto del motor tras dos rechazos sensibles (V04).
    `Gracias por contarme 🌸 Eso lo debe revisar una persona de nuestro equipo especializado.\n\n${TEXTO_ALERTA_URGENCIAS}`,
    `Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales: paso la conversación a una persona del equipo especializado 🌸\n\n${TEXTO_ALERTA_URGENCIAS}`,
    `Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales.\n\n${TEXTO_ALERTA_URGENCIAS}`,
  ];

  for (const texto of CON_LINEA_CORTA) {
    it(texto.slice(0, 70), () => {
      for (const opciones of [{ sensible: true, sintoma: true }, { sensible: true }]) {
        const r = sinPromesaInmediata(texto, CUANDO, opciones);
        assert.doesNotMatch(r, EL_MARTES, r);
        // La línea larga en lugar de la corta: «no esperes: acude a urgencias», una sola vez.
        assert.match(r, /no esperes: acude a urgencias/, r);
        assert.equal(veces(r, /acude a urgencias/), 1, r);
        assert.doesNotMatch(r, /ya te comunico/, r);
        // Idempotente.
        assert.equal(sinPromesaInmediata(r, CUANDO, opciones), r);
      }
    });
  }

  it('sin ninguna línea en el texto: la línea larga (sin cuándo)', () => {
    const r = sinPromesaInmediata('Ya te comunico con una persona del equipo especializado.', CUANDO, { sensible: true, sintoma: true });
    assert.doesNotMatch(r, EL_MARTES, r);
    assert.match(r, /acude a urgencias/, r);
    assert.equal(sinPromesaInmediata(r, CUANDO, { sensible: true, sintoma: true }), r);
  });

  it('con la línea larga ya en el texto: no se duplica ni se añade cuándo', () => {
    const r = sinPromesaInmediata(`Eso lo debe revisar una persona de nuestro equipo especializado.\n\n${TEXTO_URGENCIAS_FUERA_DE_HORARIO}`, CUANDO, { sensible: true, sintoma: true });
    assert.doesNotMatch(r, EL_MARTES, r);
    assert.equal(veces(r, /acude a urgencias/), 1, r);
  });

  it('con «urgencias» dicho por el modelo con sus palabras: se queda, una vez (sin cuándo)', () => {
    const r = sinPromesaInmediata('Eso lo revisa nuestro equipo especializado. Si empeora, ve a urgencias.', CUANDO, { sensible: true, sintoma: true });
    assert.doesNotMatch(r, EL_MARTES, r);
    assert.equal(veces(r, /urgencias/), 1, r);
  });

  it('en el turno (decidir): «me arde mucho la cara desde el plan de cuidado» un sábado en la noche', () => {
    for (const t of ['me arde mucho la cara desde el plan de cuidado', 'me arde musho la cara desde el plan de cuidado', 'se me inflamó el labio desde el servicio']) {
      const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
      assert.equal(d.escalar, true, t);
      assert.doesNotMatch(d.respuesta ?? '', EL_MARTES, `${t} → ${d.respuesta}`);
      assert.match(d.respuesta ?? '', /acude a urgencias/, `${t} → ${d.respuesta}`);
      // Lo que redacta el modelo, también.
      const r = aplicarRedaccionModelo(d, { texto: 'Eso lo debe revisar una persona de nuestro equipo especializado.', escalar: false, motivo: null, flags: ['llm'] }, false, false, t);
      assert.doesNotMatch(r.respuesta ?? '', EL_MARTES, r.respuesta ?? '');
      assert.match(r.respuesta ?? '', /acude a urgencias/, r.respuesta ?? '');
    }
  });

  it('el síntoma tras el traspaso (F3) y el texto del cerebro, fuera de horario: urgencias, sin cuándo', () => {
    const d = decidir('quiero hablar con una asesora', 'pending', ACTUAL, CONTEXTO, [], { ahora: SABADO_NOCHE });
    const f3 = decisionUrgenciasTrasTraspaso(d, ACTUAL, 'alerta', { cuando: CUANDO });
    assert.doesNotMatch(f3.respuesta ?? '', EL_MARTES, f3.respuesta ?? '');
    assert.match(f3.respuesta ?? '', /no esperes: acude a urgencias/);
    assert.doesNotMatch(decisionUrgenciasTrasTraspaso(d, ACTUAL, 'alerta', { cuando: null }).respuesta ?? '', /martes/);
    const cerebro = textoPasaAPersona(SABADO_NOCHE, { sensible: true, sintoma: true });
    assert.doesNotMatch(cerebro, EL_MARTES, cerebro);
    assert.match(cerebro, /acude a urgencias/, cerebro);
  });

  it('negativo: en horario no se añade ningún día (ni la línea larga)', () => {
    const t = 'me arde mucho la cara desde el plan de cuidado';
    const d = decidir(t, 'pending', ACTUAL, CONTEXTO, [], { ahora: MARTES });
    assert.doesNotMatch(d.respuesta ?? '', /martes|no esperes/, d.respuesta ?? '');
    const corta = `Eso lo debe revisar una persona de nuestro equipo especializado.\n\n${TEXTO_ALERTA_URGENCIAS}`;
    assert.equal(sinPromesaInmediata(corta, cuandoEscribeUnaPersona(MARTES), { sensible: true, sintoma: true }), corta);
  });

  it('negativo: sin síntoma (un medicamento), sin urgencias (ni el día)', () => {
    const r = sinPromesaInmediata('Ya te comunico con el equipo especializado.', CUANDO, { sensible: true, sintoma: false });
    assert.doesNotMatch(r, EL_MARTES, r);
    assert.doesNotMatch(r, /urgencias/, r);
  });
});
