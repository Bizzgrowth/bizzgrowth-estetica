/**
 * (fase 2): la IA manda el material del negocio que las asesoras mandaban (el PDF de términos de la asesoría, la
 * política de compra…), solo lo encendido en el CRM, una vez por conversación y nunca si el turno pasa a una persona.
 * Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { envioDeMaterial, hechoMaterial } from '../src/cerebro/cerebro';
import { leerMaterial, type MaterialCatalogo } from '../src/cerebro/contrato-catalogo';
import { archivoDelMaterial } from '../src/turnos/casos-turno';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno', ...extra }));
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

const PDF = {
  id: '11111111-1111-4111-8111-111111111111', clave: 'pdf-terminos-asesoria', tipo: 'pdf', titulo: 'Términos y condiciones de la asesoría',
  cuandoEnviar: 'Cuando pregunte en qué casos el valor de la asesoría se abona al servicio.', textoAlEnviar: 'Te comparto los términos y condiciones de la asesoría.',
  servicio: 'Asesoría', url: null, nombreArchivo: 'terminos.pdf', tipoMime: 'application/pdf',
};
const POLITICA = {
  id: '22222222-2222-4222-8222-222222222222', clave: 'enlace-politica-compra', tipo: 'enlace', titulo: 'Política de compra, retracto, cancelación y reprogramación',
  cuandoEnviar: 'Cuando pregunte por cancelar o reprogramar.', textoAlEnviar: 'Te comparto nuestra política de compra, retracto, cancelación y reprogramación',
  servicio: null, url: 'https://negocioejemplo.com/legal/politicaretracto.html', nombreArchivo: null, tipoMime: null,
};

function crmConMaterial(material: unknown[] = [PDF, POLITICA]) {
  return Object.assign(crmFalso(), { async agenteMaterial() { return { material }; } });
}

describe('lo que lee el agente del material', () => {
  it('leerMaterial: solo lo que tiene forma; un enlace sin https o un archivo sin nombre, fuera', () => {
    const l = leerMaterial({ material: [PDF, POLITICA, { ...POLITICA, clave: 'malo', url: 'http://x' }, { ...PDF, clave: 'sin-nombre', nombreArchivo: null }, null, 7] })!;
    assert.deepEqual(l.map((m) => m.clave), ['pdf-terminos-asesoria', 'enlace-politica-compra']);
    assert.equal(leerMaterial({ otra: 1 }), null);
  });

  it('el hecho dice la clave, qué es y cuándo; el envío: el enlace como texto, el archivo leído del CRM', () => {
    const lista = leerMaterial({ material: [PDF, POLITICA] })!;
    const h = hechoMaterial(lista);
    assert.equal(h.id, 'H-MATERIAL');
    assert.match(h.texto, /«pdf-terminos-asesoria»: Términos y condiciones de la asesoría \(documento PDF, Asesoría\)\. Cuándo: Cuando pregunte en qué casos/);
    assert.deepEqual(envioDeMaterial(lista[1] as MaterialCatalogo), { id: 'crm-enlace-politica-compra', tipo: 'texto', texto: 'Te comparto nuestra política de compra, retracto, cancelación y reprogramación: https://negocioejemplo.com/legal/politicaretracto.html' });
    assert.deepEqual(envioDeMaterial(lista[0] as MaterialCatalogo), { id: 'crm-pdf-terminos-asesoria', tipo: 'archivo_crm', materialId: PDF.id, nombre: 'terminos.pdf', mime: 'application/pdf', texto: PDF.textoAlEnviar });
    assert.deepEqual([...archivoDelMaterial({ base64: Buffer.from('%PDF-1.4').toString('base64') })!], [...Buffer.from('%PDF-1.4')]);
    assert.equal(archivoDelMaterial({ base64: 'no es base64 !' }), null);
    assert.equal(archivoDelMaterial(null), null);
  });
});

describe('en el cerebro', () => {
  it('sin material encendido, ni la herramienta ni el hecho (el prompt de siempre no crece)', async () => {
    const t = await conversacion({ crm: crmConMaterial([]) }).turno('¿en qué casos se abona la asesoría?', [fin('Se abona al servicio bajo términos y condiciones.')]);
    assert.ok(!t.modelo.vistas[0]!.herramientas.some((h) => h.function.name === 'enviar_material'));
    assert.doesNotMatch(sistema(t.modelo.vistas[0]!.mensajes), /H-MATERIAL/);
    assert.equal(t.r!.material, undefined);
  });

  it('«¿en qué casos se abona?»: manda el PDF detrás de la respuesta, una sola vez por conversación', async () => {
    const c = conversacion({ crm: crmConMaterial() });
    const t = await c.turno('¿en qué casos se abona la asesoría al servicio?', [
      herramienta(['enviar_material', { clave: 'pdf-terminos-asesoria' }]),
      fin('Se abona al servicio si decides continuar. Te comparto los términos y condiciones.'),
    ]);
    assert.ok(t.modelo.vistas[0]!.herramientas.some((h) => h.function.name === 'enviar_material'));
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /\[H-MATERIAL\] Material del negocio que puedes mandar/);
    assert.equal((resultadoDe(t.modelo.vistas, 'enviar_material') as { ok: boolean }).ok, true);
    assert.deepEqual(t.r!.material, [{ id: 'crm-pdf-terminos-asesoria', tipo: 'archivo_crm', materialId: PDF.id, nombre: 'terminos.pdf', mime: 'application/pdf', texto: PDF.textoAlEnviar }]);
    assert.doesNotMatch(t.r!.texto, /https?:\/\//, 'el enlace o el archivo lo manda el código, no el modelo');
    // En el turno siguiente ya no está en el material del turno: no se repite.
    const t2 = await c.turno('¿y si quiero cancelar?', [herramienta(['enviar_material', { clave: 'pdf-terminos-asesoria' }]), fin('Te cuento.')]);
    assert.equal((resultadoDe(t2.modelo.vistas, 'enviar_material') as { ok: boolean }).ok, false);
    assert.equal(t2.r!.material, undefined);
    assert.doesNotMatch(sistema(t2.modelo.vistas[0]!.mensajes), /«pdf-terminos-asesoria»/);
    assert.match(sistema(t2.modelo.vistas[0]!.mensajes), /«enlace-politica-compra»/);
  });

  it('una clave que no está, nada; con una crisis en curso, nada', async () => {
    const t = await conversacion({ crm: crmConMaterial() }).turno('mándame el folleto', [herramienta(['enviar_material', { clave: 'no-existe' }]), fin('No tengo ese folleto.')]);
    assert.equal((resultadoDe(t.modelo.vistas, 'enviar_material') as { ok: boolean }).ok, false);
    assert.equal(t.r!.material, undefined);
    const crisis = await conversacion({ crm: crmConMaterial() }).turno('ya no quiero vivir', [herramienta(['enviar_material', { clave: 'enlace-politica-compra' }]), fin('Lamento mucho lo que sientes.', { riesgo: 'crisis', tema: 'sensible' })]);
    assert.equal(crisis.r!.material, undefined);
  });
});
