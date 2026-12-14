/** El manual de servicios y las preguntas frecuentes como conocimiento del agente (ejemplo genérico en `conocimiento/`). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buscarEnManual, nombreDelManualPorId } from '../src/conocimiento/manual';

const claves = (t: string) => buscarEnManual(t, 300_000).map((f) => f.clave);

describe('manual de servicios y preguntas frecuentes', () => {
  it('encuentra el servicio por la necesidad, con tildes o sin ellas y con una falta', () => {
    for (const t of ['Necesito el servicio de muestra', 'necesito el servisio de muestra', 'quiero un servicio básico para empezar']) assert.ok(claves(t).includes('manual:servicio-ejemplo-a'), t);
    assert.equal(nombreDelManualPorId('servicio-ejemplo-b'), 'Servicio de ejemplo B');
    assert.ok(claves('qué formas de pago aceptan').includes('faq:pagos'));
  });
  it('nada para un saludo ni para una pregunta de precio sin tema', () => {
    assert.deepEqual(claves('Hola'), []);
    assert.deepEqual(claves('¿Qué precio tiene?'), []);
  });
  it('nunca devuelve una cifra de dinero distinta de la asesoría', () => {
    const todo = ['servicio de ejemplo', 'formas de pago', 'horario de atención'].flatMap((t) => buscarEnManual(t, 300_000, 10, 10)).map((f) => f.texto).join('\n');
    assert.ok(!/80\.000/.test(todo), todo);
  });
});

import { seudonimizar } from '../src/llm/seudonimizar';
describe('los nombres completos nunca salen en claro (sin la agenda por código)', () => {
  it('con un día o una hora, dos o más palabras con mayúscula pasan a [NOMBRE]; los servicios y el negocio no', () => {
    for (const t of ['Camila Rodríguez, el sábado en la tarde', 'el viernes a las 3, Paola Díaz', 'María José Pérez de la Torre, el martes', 'Elena Gómez, el lunes']) assert.match(seudonimizar(t, []).texto, /\[NOMBRE\]/, t);
    for (const t of ['Quiero el Servicio de ejemplo A', 'Negocio Ejemplo', 'Hola, soy de la ciudad del negocio', 'Me interesa el Servicio de ejemplo B el sábado']) assert.equal(seudonimizar(t, []).texto, t, t);
    assert.equal(seudonimizar('mi cc 1.023.456.789 y mi correo ana@x.co', []).texto.match(/\d{3}|@/), null);
  });
});
