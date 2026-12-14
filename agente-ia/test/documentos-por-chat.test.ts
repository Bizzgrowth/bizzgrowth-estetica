/**
 * Documentos por chat: la IA solo manda los documentos que el negocio marcó «La IA lo puede enviar» en Documentos. Le
 * llegan con el material (tipo `documento`, sin archivo ni enlace) y, al enviarlo, el CRM arma el mensaje con un enlace
 * que vence. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { envioDeMaterial, hechoMaterial } from '../src/cerebro/cerebro';
import { leerMaterial } from '../src/cerebro/contrato-catalogo';
import { textoDelEnlace } from '../src/turnos/casos-turno';

const DOCUMENTO = {
  id: '33333333-3333-4333-8333-333333333333',
  clave: 'documento-33333333-3333-4333-8333-333333333333',
  tipo: 'documento',
  titulo: 'Cuidados después del plan premium [EJEMPLO]',
  cuandoEnviar: 'Cuando pregunte qué cuidados tener después del plan premium.',
  textoAlEnviar: null,
  servicio: null,
  url: null,
  nombreArchivo: null,
  tipoMime: null,
};

describe('documentos por chat · lo que lee y manda la IA', () => {
  it('lee el documento sin archivo ni enlace y lo manda pidiéndole el mensaje al CRM', () => {
    const material = leerMaterial({ material: [DOCUMENTO, { ...DOCUMENTO, id: 'x', clave: 'MAL CLAVE' }] });
    assert.ok(material);
    assert.equal(material.length, 1);
    assert.equal(material[0]!.tipo, 'documento');
    assert.equal(material[0]!.url, null);
    assert.deepEqual(envioDeMaterial(material[0]!), { id: `crm-${DOCUMENTO.clave}`, tipo: 'enlace_documento', documentoId: DOCUMENTO.id });
    const hecho = hechoMaterial(material);
    assert.match(hecho.texto, /enlace que vence/);
    assert.match(hecho.texto, /Cuando pregunte qué cuidados/);
  });

  it('solo manda el mensaje que armó el CRM si tiene la forma', () => {
    assert.equal(textoDelEnlace({ texto: 'Hola, te compartimos el documento: https://crm.ejemplo.invalid/api/d/abc' }), 'Hola, te compartimos el documento: https://crm.ejemplo.invalid/api/d/abc');
    assert.equal(textoDelEnlace({ texto: '' }), null);
    assert.equal(textoDelEnlace(null), null);
    assert.equal(textoDelEnlace({ texto: 'x'.repeat(2001) }), null);
  });
});
