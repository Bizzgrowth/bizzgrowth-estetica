/**
 * AUD-IA: pruebas de las correcciones de la auditoría de la ventana 4-5 nov.
 * (conv 1176): horas coloquiales («Tipo 11») y la guarda de promesa de agenda con «por este chat».
 * (conv 1141 y 1393): la promesa de contacto sin traspaso, también en presente.
 * : la dirección con el barrio, como la escriben las asesoras.
 * Los textos de las pruebas son los reales de esas conversaciones, seudonimizados.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { datosDeAgenda } from '../src/motor/reglas';
import { resolverHora } from '../src/motor/agenda-tiempo';
import { DATOS_NEGOCIO, TEXTO_INFORMACION_NEGOCIO } from '../src/motor/negocio';
import { sinPromesaDeAgenda, sinPromesaDeContacto, type Redaccion } from '../src/llm/agente-llm';

const r = (texto: string, extra: Partial<Redaccion> = {}): Redaccion => ({
  texto, escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo',
  flags: ['llm'], llamadas: 1, historial: [], ...extra,
});

test('«Tipo 11» es una hora (conv 1176: la agenda la re-preguntaba)', () => {
  assert.equal(datosDeAgenda('Tipo 11').hora, 'tipo 11');
  assert.equal(resolverHora('tipo 11'), 11 * 60);
  assert.equal(datosDeAgenda('tipo 8').hora, 'tipo 8');
  assert.equal(resolverHora('tipo 8'), 8 * 60);
});

test('otras horas coloquiales («como las 11», «más o menos a las 4»)', () => {
  assert.equal(resolverHora(datosDeAgenda('como las 11 de la mañana').hora), 11 * 60);
  assert.equal(resolverHora(datosDeAgenda('más o menos a las 4').hora), 16 * 60);
  assert.equal(resolverHora(datosDeAgenda('4 más o menos').hora), 16 * 60);
});

test('«tipo N» en una frase de piel NO es una hora (0 casos reales; por si llega)', () => {
  assert.equal(datosDeAgenda('Tengo la piel tipo 3 y es sensible').hora, null);
  assert.equal(datosDeAgenda('Es acné tipo 2 según el dermatólogo').hora, null);
});

test('«te confirma POR ESTE CHAT el día y la hora» es promesa y se quita (conv 1176, msg 00:14 y 13:48)', () => {
  const caso1 = sinPromesaDeAgenda(
    { agenda: null, faltaParaAgendar: 'hora', agendaTraspaso: false },
    r('Ya quedó anotado, Elizabeth. El equipo te confirma por este chat el día y la hora de tu asesoría 🌸', { motivo: 'agendar' }),
  );
  assert.ok(caso1.flags.includes('llm_promesa_agenda_quitada'));
  assert.doesNotMatch(caso1.texto, /anotad|confirma/i);
  assert.match(caso1.texto, /hora/i);

  const caso2 = sinPromesaDeAgenda(
    { agenda: null, faltaParaAgendar: 'hora', agendaTraspaso: false },
    r('El equipo te confirma por este chat el día y la hora de tu cita.', { motivo: 'agendar' }),
  );
  assert.ok(caso2.flags.includes('llm_promesa_agenda_quitada'));
  assert.doesNotMatch(caso2.texto, /confirma/i);
});

test('la promesa de contacto sin traspaso se quita, también en presente (conv 1141 y 1393)', () => {
  const respaldo = 'Con gusto te ayudo. ¿Qué te gustaría saber?';
  // conv 1393: presente («te contacta»), sin paso de agenda y sin que el modelo marcara «agendar».
  const caso1393 = sinPromesaDeContacto(
    { traspaso: false, respaldo },
    r('Gracias, Alexandra 🌸 Con esos datos el equipo te contacta para coordinar tu asesoría de Plan total. ¿Hay algo del servicio que quieras que te cuente?'),
  );
  assert.ok(caso1393.flags.includes('llm_promesa_contacto_quitada'));
  assert.doesNotMatch(caso1393.texto, /contacta|coordinar/i);
  assert.match(caso1393.texto, /Gracias/);

  // conv 1141: futuro («el equipo te escribirá para coordinar tu asesoría»).
  const caso1141 = sinPromesaDeContacto(
    { traspaso: false, respaldo },
    r('Listo, el equipo te escribirá para coordinar tu asesoría 🌸 Si mientras tanto tienes otra duda, aquí estoy.'),
  );
  assert.ok(caso1141.flags.includes('llm_promesa_contacto_quitada'));
  assert.doesNotMatch(caso1141.texto, /escribira|coordinar/i);
  assert.match(caso1141.texto, /aquí estoy/);
});

test('si el turno SÍ traspasa, la frase de contacto es verdad y se queda', () => {
  const respaldo = 'Con gusto te ayudo.';
  const conTraspaso = sinPromesaDeContacto(
    { traspaso: true, respaldo },
    r('¡Perfecto, el jueves en la tarde! Una asesora te escribe por este chat para confirmarte la hora 🌸'),
  );
  assert.equal(conTraspaso.texto, '¡Perfecto, el jueves en la tarde! Una asesora te escribe por este chat para confirmarte la hora 🌸');
  const delModelo = sinPromesaDeContacto(
    { traspaso: false, respaldo },
    r('Una persona del equipo te escribe por aquí en un momento 💕', { escalar: true }),
  );
  assert.equal(delModelo.texto, 'Una persona del equipo te escribe por aquí en un momento 💕');
});

test('si la respuesta entera era la promesa, sale el respaldo del motor', () => {
  const respaldo = 'Con gusto te ayudo. ¿Qué te gustaría saber?';
  const caso = sinPromesaDeContacto({ traspaso: false, respaldo }, r('El equipo te escribirá para coordinar tu asesoría.'));
  assert.equal(caso.texto, respaldo);
  assert.equal(caso.redactadoPor, 'reglas');
  assert.ok(caso.flags.includes('llm_promesa_contacto_quitada'));
});

