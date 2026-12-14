/**
 * (revisión de conversaciones reales): la IA no entra en bucle con el contestador automático de otra
 * empresa (menús, «haz clic aquí», «un placer poder ayudarte», el mismo texto cada 30 min), y un cliente de verdad que
 * escribe rápido o repite el texto del anuncio sigue recibiendo respuesta. Datos inventados (la empresa es ficticia).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { huella, PREFIJO_HUELLA } from '../src/turnos/antispam';
import {
  decidirContestador,
  fraseDeContestador,
  MOTIVO_CONTESTADOR,
  MOTIVO_CONTESTADOR_NUEVO,
  NOTA_CONTESTADOR,
  PREFIJO_SENAL_CONTESTADOR,
  senalesDelMensaje,
  type TurnoParaContestador,
} from '../src/turnos/contestador';
import { correr } from './apoyo-agenda';

const OFERTA = 'Si nos escribes para consultas de tus servicios de Telefonía Ejemplo, haz clic aquí 👉 https://ejemplo.test/ayuda';
const DESPEDIDA = 'Un placer poder ayudarte.\r\n¡Hasta pronto! 👋';
const ANUNCIO = 'Hola quiero información del PLAN_TOTAL';
const marcaHuella = (t: string) => `${PREFIJO_HUELLA}${huella(t.replace(/\s+/g, ' ').trim())}`;
const turno = (flags: string[], haceH = 0.5): TurnoParaContestador => ({ flags, haceH });
const sinTiempo = (texto: string) => ({ texto, segundosTrasRespuesta: null });

describe('contestador automático · frases de bot de empresa', () => {
  it('reconoce menús, mensajes automáticos, «haz clic aquí» y despedidas de servicio al cliente', () => {
    for (const t of [
      OFERTA,
      DESPEDIDA,
      'Marca 1 para ventas, 2 para soporte técnico',
      'Por favor responde con el número de la opción que necesitas',
      'Selecciona una opción del menú principal',
      'Este es un mensaje automático, por favor no respondas a este mensaje.',
      'Gracias por comunicarte con Telefonía Ejemplo. En breve uno de nuestros asesores te atenderá.',
      'Tu número de radicado es 12345',
    ]) assert.equal(fraseDeContestador(t), true, t);
  });

  it('no confunde lo que escribe un cliente', () => {
    for (const t of [
      ANUNCIO,
      'hola',
      'quiero info del plan total',
      '¿cuánto cuesta la asesoría?',
      'Gracias, fue un placer hablar con ustedes',
      '¿Qué marca de plan premium usan?',
      'me sirve la opción 2 del horario',
      'te envío 2 fotos de mi cara',
      'Soy la asistente del profesional, escribo por mi jefa',
    ]) assert.equal(fraseDeContestador(t), false, t);
  });
});

describe('contestador automático · decisión (pura)', () => {
  it('REPRO: el bucle con el bot de otra empresa se corta en el segundo mensaje y deja la nota una sola vez', () => {
    // 1.ª oferta: una sola señal (la frase): se responde.
    const v1 = decidirContestador(sinTiempo(OFERTA), []);
    assert.equal(v1.omitir, null);
    const t1 = turno([marcaHuella(OFERTA), ...v1.marcas]);
    assert.ok(t1.flags.includes(`${PREFIJO_SENAL_CONTESTADOR}frase`));
    // La despedida: segunda señal en la conversación: deja de responder (primera vez: con nota).
    const v2 = decidirContestador(sinTiempo(DESPEDIDA), [t1]);
    assert.equal(v2.omitir, MOTIVO_CONTESTADOR_NUEVO);
    assert.ok(v2.marcas.includes(MOTIVO_CONTESTADOR));
    // De ahí en adelante, silencio sin nota nueva.
    const t2 = turno([marcaHuella(DESPEDIDA), ...v2.marcas, MOTIVO_CONTESTADOR_NUEVO]);
    for (const t of [OFERTA, DESPEDIDA, 'No pude abrir la foto']) assert.equal(decidirContestador(sinTiempo(t), [t2, t1]).omitir, MOTIVO_CONTESTADOR, t);
  });

  it('un texto largo a los 2 s de la respuesta de la IA más una frase de bot basta en el primer mensaje', () => {
    assert.deepEqual(senalesDelMensaje({ texto: OFERTA, segundosTrasRespuesta: 2 }, []), ['frase', 'rapido']);
    assert.equal(decidirContestador({ texto: OFERTA, segundosTrasRespuesta: 2 }, []).omitir, MOTIVO_CONTESTADOR_NUEVO);
  });

  it('falso positivo: un cliente que manda tres mensajes seguidos (y largos, justo después de la respuesta) sigue recibiendo respuesta', () => {
    const anteriores: TurnoParaContestador[] = [];
    for (const [i, texto] of ['hola', 'quiero información del plan total y del plan avanzado para este mes', '¿cuánto cuesta la asesoría con el profesional y qué incluye?'].entries()) {
      const v = decidirContestador({ texto, segundosTrasRespuesta: i === 0 ? null : 2 }, anteriores);
      assert.equal(v.omitir, null, texto);
      anteriores.unshift(turno([marcaHuella(texto), ...v.marcas], 0));
    }
  });

  it('falso positivo: repetir el texto del anuncio, aun rápido y varias veces, no es un contestador (falta la frase de bot)', () => {
    const t1 = turno([marcaHuella(ANUNCIO)], 2);
    const v2 = decidirContestador({ texto: ANUNCIO, segundosTrasRespuesta: 1 }, [t1]);
    assert.deepEqual(senalesDelMensaje({ texto: ANUNCIO, segundosTrasRespuesta: 1 }, [t1]), ['repetido']);
    assert.equal(v2.omitir, null);
    const t2 = turno([marcaHuella(ANUNCIO), ...v2.marcas], 1);
    assert.equal(decidirContestador({ texto: ANUNCIO, segundosTrasRespuesta: 1 }, [t2, t1]).omitir, null);
  });

  it('ya marcada: una persona que escribe algo protegido (pide una persona, salud) sin señales de bot sí se responde', () => {
    const marcada = [turno([MOTIVO_CONTESTADOR, `${PREFIJO_SENAL_CONTESTADOR}frase`])];
    assert.equal(decidirContestador(sinTiempo('quiero hablar con una asesora'), marcada, true).omitir, null);
    assert.equal(decidirContestador(sinTiempo('quiero hablar con una asesora'), marcada, false).omitir, MOTIVO_CONTESTADOR);
    assert.equal(decidirContestador(sinTiempo(DESPEDIDA), marcada, true).omitir, MOTIVO_CONTESTADOR, 'con señal de bot, sigue en silencio');
  });

  it('pasadas 24 h, lo de antes ya no cuenta', () => {
    const viejo = turno([MOTIVO_CONTESTADOR, `${PREFIJO_SENAL_CONTESTADOR}frase`], 30);
    assert.equal(decidirContestador(sinTiempo('hola, quiero agendar'), [viejo]).omitir, null);
    assert.equal(decidirContestador(sinTiempo(DESPEDIDA), [viejo]).omitir, null, 'una sola señal reciente');
  });
});

describe('contestador automático · con CasosTurno (montaje de producción, modelo doble)', () => {
  it('el bot de otra empresa cada 30 min: una respuesta, luego silencio y UNA nota para el equipo', async () => {
    const pasos = Array.from({ length: 8 }, (_, i) => ({ texto: i % 2 === 0 ? OFERTA : DESPEDIDA, enS: i * 1800, conversacion: '9501' }));
    const { salidas } = await correr(pasos);
    const respondidos = salidas.filter((s) => s.enviado.length > 0).length;
    assert.ok(respondidos <= 2, `a lo sumo dos respuestas: ${salidas.map((s) => `${s.estado}/${s.motivo}`).join(' · ')}`);
    assert.equal(salidas[1]?.motivo, MOTIVO_CONTESTADOR_NUEVO);
    for (const s of salidas.slice(2)) assert.deepEqual([s.estado, s.motivo, s.enviado.length], ['omitido', MOTIVO_CONTESTADOR, 0]);
    const notas = salidas.flatMap((s) => s.notas).filter((n) => n === NOTA_CONTESTADOR);
    assert.equal(notas.length, 1, 'la nota, una sola vez');
  });

  it('falso positivo: un cliente con tres mensajes seguidos recibe respuesta y ningún turno queda como contestador', async () => {
    const { salidas } = await correr([
      { texto: 'hola', enS: 0, conversacion: '9502' },
      { texto: 'quiero información del plan total', enS: 3, conversacion: '9502' },
      { texto: '¿cuánto cuesta la asesoría?', enS: 6, conversacion: '9502' },
    ]);
    assert.ok(salidas.some((s) => s.enviado.length > 0), 'se le responde');
    assert.ok(salidas.every((s) => s.motivo !== MOTIVO_CONTESTADOR && s.motivo !== MOTIVO_CONTESTADOR_NUEVO), salidas.map((s) => s.motivo).join(','));
  });
});
