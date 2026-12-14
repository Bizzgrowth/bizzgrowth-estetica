/**
 * IA-10 (caso «foto de la fachada»): el cliente manda la foto de la fachada o de la entrada («¿es aquí?»). Es una pregunta
 * de ubicación, no una foto especializada:
 *  · si la foto se lee, el lector la clasifica «lugar» y no pasa a una persona por sí sola;
 *  · si no se lee (solo se leen las de un pago), lo que escribió con ella le dice al modelo que es una pregunta de ubicación.
 * Datos sintéticos.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizar } from '../src/motor/salida';
import { AVISO_ARCHIVO_SIN_ABRIR, AVISO_COMPROBANTE_SIN_LEER, AVISO_FOTO_DE_UBICACION, avisoDelArchivoDelTurno } from '../src/turnos/casos-turno';
import { conFotos, fotoAPersona, fotoDeLectura, preguntaDeUbicacion } from '../src/turnos/fotos';
import { INSTRUCCION_VISION, INSTRUCCION_VISION_PDF, lecturaFinal, leerRespuestaModelo } from '../src/vision/lector-imagenes';
import type { Decision } from '../src/turnos/decidir';

const TOKENS = { entrada: 10, salida: 10 };

describe('IA-10 · la foto de un lugar en el lector de fotos', () => {
  it('la instrucción tiene el tipo «lugar» (fachada, entrada, letrero, calle, mapa) como pregunta de ubicación', () => {
    for (const t of ['"lugar"', 'fachada', '¿es aquí?', 'pregunta de ubicación, no una consulta especializada']) assert.ok(INSTRUCCION_VISION.includes(t), t);
    assert.ok(INSTRUCCION_VISION_PDF.includes('"lugar"'));
  });
});

describe('IA-10 · la foto sin leer con una pregunta por el sitio', () => {

  it('foto con «¿es aquí?» sin leer (no es de un pago, o la lectura apagada): el aviso de ubicación, no el de la foto', () => {
    const imagen = { url: 'https://chatwoot.invalid/rails/active_storage/x.jpg', tipo: 'image/jpeg', bytes: 1000 };
    assert.equal(avisoDelArchivoDelTurno({ texto: '¿Es aquí?', imagen, fotoSinLeer: 'no_es_pago', adjunto: null }, ['¿Es aquí?']), AVISO_FOTO_DE_UBICACION);
    assert.equal(avisoDelArchivoDelTurno({ texto: '¿Es aquí?', imagen, adjunto: null }, ['¿Es aquí?']), AVISO_FOTO_DE_UBICACION);
    assert.match(AVISO_FOTO_DE_UBICACION, /pregunta de ubicación, no una consulta especializada/);
    assert.match(AVISO_FOTO_DE_UBICACION, /dirección del negocio/);
  });

  it('lo de antes no cambia: sin pregunta por el sitio, el aviso de siempre; en el paso del pago, el del comprobante; sin foto, nada', () => {
    const imagen = { url: 'https://chatwoot.invalid/rails/active_storage/x.jpg', tipo: 'image/jpeg', bytes: 1000 };
    assert.equal(avisoDelArchivoDelTurno({ texto: 'mira', imagen, fotoSinLeer: 'no_es_pago', adjunto: null }, ['mira']), AVISO_ARCHIVO_SIN_ABRIR);
    assert.equal(avisoDelArchivoDelTurno({ texto: 'ya llegué, te mando el pago', imagen, fotoSinLeer: 'pago', adjunto: null }, ['ya llegué, te mando el pago']), AVISO_COMPROBANTE_SIN_LEER);
    assert.equal(avisoDelArchivoDelTurno({ texto: 'mira', imagen, adjunto: null }, ['mira']), null);
    assert.equal(avisoDelArchivoDelTurno({ texto: '¿es aquí?', adjunto: null }, ['¿es aquí?']), null);
    assert.equal(avisoDelArchivoDelTurno({ texto: '', adjunto: ['image'], fotoSinLeer: 'no_es_pago' }, []), AVISO_ARCHIVO_SIN_ABRIR);
  });
});
