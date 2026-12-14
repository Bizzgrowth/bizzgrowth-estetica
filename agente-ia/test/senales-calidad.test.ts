/**
 * las señales de palabras de las fallas medidas (`src/motor/senales-calidad.ts`). Casos
 * inventados con la forma de los reales (sin datos de nadie).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizar } from '../src/motor/salida';
import {
  hablaDeAudios,
  hablaDeUnPagoHecho,
  loDejaParaDespues,
  lunesDeLaOtraSemana,
  pideLaOtraSemana,
  pideVerHorariosOtraVez,
  pideVirtualOEstaFuera,
  preguntaMediosDePago,
} from '../src/motor/senales-calidad';

const n = normalizar;

test('E2: fuera de la ciudad o videollamada', () => {
  for (const t of ['Si me gustaría pero la otra semana ya que vivo en el Tolima', 'Vamos hacer una videollamada', 'Bucaramanga', 'soy de Medellín', '¿hacen asesoría virtual?', 'no vivo en la ciudad del negocio', 'estoy en Miami']) {
    assert.equal(pideVirtualOEstaFuera(n(t)), true, t);
  }
  for (const t of ['Soy el asistente virtual', 'vivo en Suba', 'quiero agendar en la mañana', 'quiero una asesoría']) assert.equal(pideVirtualOEstaFuera(n(t)), false, t);
});

test('E4: preguntar cómo se paga no es un pago hecho', () => {
  assert.equal(preguntaMediosDePago(n('¿Qué medios de pago tienen?')), true);
  assert.equal(preguntaMediosDePago(n('aceptan tarjeta de crédito?')), true);
  assert.equal(preguntaMediosDePago(n('cómo se paga la asesoría')), true);
  assert.equal(hablaDeUnPagoHecho(n('¿Qué medios de pago tienen?')), false);
  for (const t of ['ya pagué, te mando el comprobante', 'me cobraron doble', 'quiero la devolución']) assert.equal(hablaDeUnPagoHecho(n(t)), true, t);
});

test('E5: habla de audios', () => {
  for (const t of ['Por audios', 'Mandé un audio', 'te mandé una nota de voz', '¿me escuchas?']) assert.equal(hablaDeAudios(n(t)), true, t);
  assert.equal(hablaDeAudios(n('quiero agendar')), false);
});

test('E6: «yo llamo», «después le aviso», «lo voy a pensar»', () => {
  for (const t of ['Yo viajo la próxima semana yo llamo para apartar la cita', 'después les aviso', 'lo voy a pensar', 'déjame lo pienso', 'ya te confirmo', 'cuando tenga la plata les escribo']) {
    assert.equal(loDejaParaDespues(n(t)), true, t);
  }
  for (const t of ['quiero agendar', 'el martes a las 8 me sirve', 'todavía no tengo cita']) assert.equal(loDejaParaDespues(n(t)), false, t);
});

test('E6: «la otra semana» (y no si lo niega); su lunes', () => {
  for (const t of ['la otra semana ya que vivo en el Tolima', 'mejor para la próxima semana', 'la semana que viene en la mañana']) assert.equal(pideLaOtraSemana(n(t)), true, t);
  for (const t of ['la otra semana no puedo', 'no puedo la próxima semana', 'esta semana']) assert.equal(pideLaOtraSemana(n(t)), false, t);
  // Jueves → lunes 16; domingo 15 → lunes 16; sábado 14 → lunes 16; lunes 16 → lunes 23.
  assert.equal(lunesDeLaOtraSemana(new Date('2026-11-12T15:00:00Z')), '2026-11-16');
  assert.equal(lunesDeLaOtraSemana(new Date('2026-11-15T15:00:00Z')), '2026-11-16');
  assert.equal(lunesDeLaOtraSemana(new Date('2026-11-14T15:00:00Z')), '2026-11-16');
  assert.equal(lunesDeLaOtraSemana(new Date('2026-11-16T15:00:00Z')), '2026-11-23');
});

test('E6: pedir los horarios otra vez', () => {
  for (const t of ['¿cuáles eran los horarios?', 'me los repites', 'recuérdame las opciones']) assert.equal(pideVerHorariosOtraVez(n(t)), true, t);
  assert.equal(pideVerHorariosOtraVez(n('gracias')), false);
});
