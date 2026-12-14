/**
 * (sandbox de la laptop, conversación 4). El cliente escribió «me llamo gorda» y después «me llamo
 * maria»; a cada «¿cómo me llamo?» la IA contestó «tu nombre me llega como un dato reservado». Tres fallos:
 *  1. el nombre solo se restauraba en el turno en que se decía (al siguiente, el modelo veía [NOMBRE] sin valor);
 *  2. el modelo le explicaba al cliente la protección interna de los datos;
 *  3. un apodo o una palabra de prueba contaba como nombre (también el de la cita).
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claveHistorial, claveNombre, MemoriaHistorial } from '../src/llm/historial';
import { verificarSalida } from '../src/llm/verificar-salida';
import { datosDelPerfilIa } from '../src/motor/agenda-perfil';
import { nombreEnTexto } from '../src/turnos/naturalidad';
import { redisEnMemoria } from './apoyo';

const silencio = { warn: () => undefined };

describe('el nombre se recuerda entre turnos', () => {
  it('lo dicho en un turno se lee en el siguiente, en su propia clave', async () => {
    const h = new MemoriaHistorial(redisEnMemoria(), silencio);
    assert.equal(await h.nombreRecordado('4'), null);
    await h.recordarNombre('4', 'Maria');
    assert.equal(await h.nombreRecordado('4'), 'Maria');
    assert.equal(await h.nombreRecordado('5'), null);
    assert.notEqual(claveNombre('4'), claveHistorial('4'));
  });

  it('importar un lote de Chatwoot no borra el nombre recordado', async () => {
    const h = new MemoriaHistorial(redisEnMemoria(), silencio);
    await h.recordarNombre('4', 'Maria');
    await h.importar('4', 'cw:10', [{ rol: 'user', texto: 'hola' }], 1_000, 10);
    assert.equal(await h.nombreRecordado('4'), 'Maria');
  });

  it('con Redis caído no lanza: sin nombre', async () => {
    const roto = { ...redisEnMemoria(), hgetall: async () => Promise.reject(new Error('caído')), hset: async () => Promise.reject(new Error('caído')) };
    const h = new MemoriaHistorial(roto, silencio);
    await h.recordarNombre('4', 'Maria');
    assert.equal(await h.nombreRecordado('4'), null);
  });
});

describe('la respuesta no habla de la protección interna', () => {
  for (const t of [
    'No tengo tu nombre, el sistema me lo muestra como un dato reservado.',
    'Tu nombre me llega como un dato reservado, así que no puedo repetirlo.',
    'Me dijiste que te llamas, pero el sistema me lo muestra reservado.',
    'Lo veo seudonimizado, no puedo leerlo.',
  ]) {
    it(`bloquea «${t.slice(0, 50)}…»`, () => {
      const v = verificarSalida(t, [], 0);
      assert.equal(v.ok, false);
      assert.equal(v.motivo, 'expone_interno');
    });
  }
  for (const t of ['¿Me recuerdas tu nombre? 🌸', 'Tus datos se usan solo para agendar tu asesoría.', 'Con gusto, [NOMBRE]. ¿En qué te ayudo?']) {
    it(`deja pasar «${t}»`, () => assert.equal(verificarSalida(t, [], 0).ok, true));
  }
});

describe('un apodo o una palabra de prueba no es un nombre', () => {
  it('«me llamo gorda» no da nombre para saludar; «me llamo maria» sí', () => {
    assert.equal(nombreEnTexto('me llamo gorda'), null);
    assert.equal(nombreEnTexto('me llamo maria'), 'Maria');
  });

  it('para la cita hacen falta el nombre y el primer apellido', () => {
    const nombre = (t: string) => datosDelPerfilIa(t, { pidio: true }).partes.includes('nombre');
    assert.equal(nombre('me llamo maria'), false);
    assert.equal(nombre('me llamo gorda'), false);
    assert.equal(nombre('me llamo maria gorda'), false);
    assert.equal(nombre('nombre demo, cédula 52123456'), false);
    assert.equal(nombre('me llamo María Pérez'), true);
    assert.equal(nombre('Ana Pérez Ruiz, cédula 52123456'), true);
  });
});
