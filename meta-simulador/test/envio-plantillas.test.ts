import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { analizarEnvio, respuestaAceptado, type ContextoEnvio } from '../src/meta/envio';
import { PLANTILLAS, paginarPlantillas, renderizarPlantilla } from '../src/meta/plantillas';
import { ANA } from './apoyo';
import { chatwootConstruye, chatwootEncuentraPlantilla, chatwootProcesaRespuesta } from './oraculo-chatwoot';

const ctx: ContextoEnvio = {
  plantillas: PLANTILLAS,
  esSintetico: (d) => d === ANA,
  mediaExiste: (id) => id === '991',
  linkPermitido: (l) => l.startsWith('https://chat.ejemplo/'),
};

function ok(cuerpo: unknown) {
  const r = analizarEnvio(cuerpo, ctx);
  assert.ok(r.ok, `se esperaba aceptado y llegó ${JSON.stringify(!r.ok && r.error.cuerpo)}`);
  return r.envio;
}
function error(cuerpo: unknown): number {
  const r = analizarEnvio(cuerpo, ctx);
  assert.ok(!r.ok, 'se esperaba un error');
  // Formato de Meta (error-codes.md:24-52), y Chatwoot guarda error.message (base_service.rb:44-55).
  const e = r.error.cuerpo.error;
  assert.match(e.message, /^\(#\d+\) /);
  assert.equal(e.error_data.messaging_product, 'whatsapp');
  assert.equal(typeof e.fbtrace_id, 'string');
  assert.equal(chatwootProcesaRespuesta(r.error.status, r.error.cuerpo).externalError, e.message);
  return e.code;
}

const cuerpoPlantilla = (params: string[], nombre = 'sim_recordatorio_cita', idioma = 'es') =>
  chatwootConstruye.plantilla(ANA, nombre, idioma, [{ type: 'body', parameters: params.map((t) => ({ type: 'text', text: t })) }]);

describe('envíos de Chatwoot (POST /messages)', () => {
  it('texto, con context nulo como lo manda Chatwoot', () => {
    const e = ok(chatwootConstruye.texto(ANA, 'Hola, ¿en qué te ayudo?'));
    assert.deepEqual(e.mensaje, { tipo: 'texto', texto: 'Hola, ¿en qué te ayudo?' });
    assert.equal(e.respondeA, null);
    assert.equal(ok(chatwootConstruye.texto(ANA, 'x', 'wamid.A')).respondeA, 'wamid.A');
  });

  it('respuesta con la forma de Meta (messages_send-messages.md:130-147) y Chatwoot toma messages[0].id', () => {
    const e = ok(chatwootConstruye.texto(`+${ANA}`, 'x'));
    const r = respuestaAceptado(e, 'wamid.Z');
    assert.deepEqual(r, { messaging_product: 'whatsapp', contacts: [{ input: `+${ANA}`, wa_id: ANA }], messages: [{ id: 'wamid.Z' }] });
    assert.equal(chatwootProcesaRespuesta(200, r).sourceId, 'wamid.Z');
  });

  it('interactivo con action como CADENA JSON (≤ 3 → botones; > 3 → lista)', () => {
    const b = ok(chatwootConstruye.interactivo(ANA, '¿Qué horario?', [{ title: 'Mañana', value: 'manana' }, { title: 'Tarde', value: 'tarde' }]));
    assert.deepEqual(b.mensaje, { tipo: 'interactivo', subtipo: 'button', texto: '¿Qué horario?', opciones: [{ id: 'manana', titulo: 'Mañana' }, { id: 'tarde', titulo: 'Tarde' }] });
    const items = [1, 2, 3, 4].map((n) => ({ title: `Opción ${n}`, value: `o${n}` }));
    const l = ok(chatwootConstruye.interactivo(ANA, 'Elige', items));
    assert.ok(l.mensaje.tipo === 'interactivo' && l.mensaje.subtipo === 'list' && l.mensaje.opciones.length === 4);
  });

  it('interactivo con action como objeto también vale', () => {
    const c = chatwootConstruye.interactivo(ANA, 'x', [{ title: 'Sí', value: 'si' }]) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    c.interactive.action = JSON.parse(c.interactive.action);
    assert.ok(ok(c).mensaje.tipo === 'interactivo');
  });

  it('adjuntos por link (v24.0) y por id existente', () => {
    const i = ok(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/x.jpg', 'pie'));
    assert.deepEqual(i.mensaje, { tipo: 'media', clase: 'imagen', link: 'https://chat.ejemplo/rails/active_storage/x.jpg', mediaId: undefined, pie: 'pie', nombreArchivo: undefined, voz: undefined });
    const d = ok(chatwootConstruye.adjunto(ANA, 'document', 'https://chat.ejemplo/y.pdf', '', 'y.pdf'));
    assert.ok(d.mensaje.tipo === 'media' && d.mensaje.clase === 'documento' && d.mensaje.nombreArchivo === 'y.pdf');
    const a = ok({ messaging_product: 'whatsapp', to: ANA, type: 'audio', audio: { id: '991' } });
    assert.ok(a.mensaje.tipo === 'media' && a.mensaje.mediaId === '991');
  });

  it('errores con código de Meta', () => {
    assert.equal(error({ ...chatwootConstruye.texto(ANA, 'x'), messaging_product: 'sms' }), 100);
    assert.equal(error({ messaging_product: 'whatsapp', to: ANA, type: 'text', text: {} }), 131008);
    assert.equal(error({ messaging_product: 'whatsapp', to: ANA, type: 'location', location: {} }), 131051);
    assert.equal(error({ messaging_product: 'whatsapp', to: ANA, type: 'image', image: { id: 'no-existe' } }), 131009);
    assert.equal(error({ messaging_product: 'whatsapp', to: ANA, type: 'image', image: {} }), 131008);
    // SSRF: solo enlaces de Chatwoot.
    assert.equal(error(chatwootConstruye.adjunto(ANA, 'image', 'http://169.254.169.254/latest/meta-data')), 131009);
    assert.equal(error(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo.atacante.co/x.jpg')), 131009);
    // Fuera de los clientes del simulador: no «entrega» a números que podrían ser reales.
    assert.equal(error(chatwootConstruye.texto('573001234567', 'x')), 131026);
    assert.equal(error(chatwootConstruye.texto('573909990150', 'x')), 131026);
    assert.equal(error({ messaging_product: 'whatsapp', recipient_type: 'individual', recipient: 'CO.123', type: 'text', text: { body: 'x' } }), 131026);
    const muchos = chatwootConstruye.interactivo(ANA, 'x', [{ title: 'a', value: 'a' }]) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    muchos.interactive.action = JSON.stringify({ buttons: [1, 2, 3, 4].map((n) => ({ type: 'reply', reply: { id: `${n}`, title: `${n}` } })) });
    assert.equal(error(muchos), 131009);
  });
});

describe('plantillas', () => {
  it('Chatwoot encuentra las tres por nombre, idioma (sin mayúsculas) y APPROVED', () => {
    for (const p of PLANTILLAS) assert.ok(chatwootEncuentraPlantilla(PLANTILLAS as any, p.name, p.language.toUpperCase())); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.deepEqual(PLANTILLAS.map((p) => p.category).sort(), ['MARKETING', 'UTILITY', 'UTILITY']);
    const recordatorio = PLANTILLAS.find((p) => p.name === 'sim_recordatorio_cita')!;
    assert.deepEqual(recordatorio.components.find((c) => c.type === 'BUTTONS'), {
      type: 'BUTTONS',
      buttons: [{ type: 'QUICK_REPLY', text: 'Confirmar' }, { type: 'QUICK_REPLY', text: 'Reagendar' }],
    });
  });

  it('campos de cada plantilla como en los ejemplos de la página de plantillas de Meta', () => {
    const ruta = join(__dirname, 'fixtures', 'meta-plantillas-ejemplos.json');
    const { creacion, estado } = JSON.parse(readFileSync(ruta, 'utf8')) as { creacion: unknown; estado: unknown };
    const doc = JSON.stringify([creacion, estado]);
    for (const campo of ['name', 'language', 'category', 'parameter_format', 'components', 'example', 'body_text', 'status']) {
      assert.ok(doc.includes(`"${campo}"`), `la página de Meta no trae "${campo}"`);
      assert.ok(JSON.stringify(PLANTILLAS).includes(`"${campo}"`), `falta "${campo}" en las plantillas`);
    }
  });

  it('paginación: datos y luego {data: []} sin paging (la recursión de Chatwoot termina)', () => {
    const p1 = paginarPlantillas(PLANTILLAS, {});
    assert.ok(p1.status === 200 && 'data' in p1.cuerpo);
    assert.equal(p1.cuerpo.data.length, 3);
    const after = (p1.cuerpo as { paging?: { cursors: { after: string } } }).paging!.cursors.after;
    const p2 = paginarPlantillas(PLANTILLAS, { after });
    assert.deepEqual(p2, { status: 200, cuerpo: { data: [] } });
    const p3 = paginarPlantillas(PLANTILLAS, { limit: '2' });
    assert.ok('data' in p3.cuerpo && p3.cuerpo.data.length === 2);
    assert.equal(paginarPlantillas(PLANTILLAS, { after: 'basura' }).status, 400);
  });

  it('renderiza con los parámetros que manda Chatwoot', () => {
    const r = renderizarPlantilla(PLANTILLAS, cuerpoPlantilla(['Ana', 'asesoría', 'lunes 12', '10:00']).template);
    assert.ok(r.ok);
    assert.equal(r.plantilla.texto, 'Hola Ana, te recordamos tu cita de asesoría el lunes 12 a las 10:00 en Negocio Ejemplo. ¿Nos confirmas tu asistencia?');
    assert.deepEqual(r.plantilla.botones, ['Confirmar', 'Reagendar']);
    assert.equal(r.plantilla.encabezado, 'Recordatorio de cita');
  });

  it('132001 si no existe en ese idioma; 132000 si no cuadran los parámetros', () => {
    assert.equal(error(cuerpoPlantilla(['Ana'], 'no_existe')), 132001);
    assert.equal(error(cuerpoPlantilla(['Ana', 'b', 'c', 'd'], 'sim_recordatorio_cita', 'en_US')), 132001);
    assert.equal(error(cuerpoPlantilla(['Ana'])), 132000);
    assert.equal(error(cuerpoPlantilla(['Ana', 'b', 'c', 'd', 'e'])), 132000);
  });
});
