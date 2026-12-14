import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { marcaUnix, nuevoMediaId, nuevoWamid, payloadEntrante, payloadEstado, type Negocio } from '../src/meta/formato';
import { NUMERO, PNID, WABA } from './apoyo';
import { chatwootEncuentraCanal, chatwootLee } from './oraculo-chatwoot';

const negocio: Negocio = { wabaId: WABA, phoneNumberId: PNID, numeroVisible: NUMERO.slice(1) };
const ana = { waId: '573909990101', nombre: 'Ana Prueba' };
const media = { id: '991234567812345', mimeType: 'image/jpeg', sha256: 'ab'.repeat(32) };

/** Primer ejemplo JSON de la página de webhooks de Meta (la URL y la fecha de consulta, en el propio archivo). */
function ejemploDeMeta(): unknown {
  const ruta = join(__dirname, 'fixtures', 'meta-webhook-mensaje-texto.json');
  const { ejemplo } = JSON.parse(readFileSync(ruta, 'utf8')) as { ejemplo?: unknown };
  assert.ok(ejemplo, 'no se encontró el ejemplo JSON de Meta');
  return ejemplo;
}

/** Claves cuyo VALOR es fijo en Meta (no un dato): se comparan tal cual. */
const FIJAS = new Set(['object', 'field', 'messaging_product', 'type']);

/** Forma: mismas claves a todos los niveles, mismo tipo de hoja y mismos valores fijos. */
function forma(v: unknown, clave = ''): unknown {
  if (Array.isArray(v)) return [forma(v[0])];
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, forma((v as Record<string, unknown>)[k], k)]));
  return FIJAS.has(clave) ? `${typeof v}:${String(v)}` : typeof v;
}

describe('payload de entrada: forma de Meta', () => {
  it('un texto tiene exactamente la forma del ejemplo primario de Meta (claves, tipos y valores fijos)', () => {
    const p = payloadEntrante(negocio, ana, nuevoWamid(), marcaUnix(), { tipo: 'texto', texto: 'hola' });
    assert.deepEqual(forma(p), forma(ejemploDeMeta()));
  });

  it('wamid con prefijo wamid. y base64; ids de media numéricos', () => {
    const w = nuevoWamid();
    assert.match(w, /^wamid\.[A-Za-z0-9+/]+=*$/);
    assert.match(Buffer.from(w.slice(6), 'base64').toString(), /^SIM\./);
    assert.notEqual(nuevoWamid(), w);
    assert.match(nuevoMediaId(), /^99\d{14}$/);
  });

  it('el canal lo encuentra Chatwoot por display_phone_number + phone_number_id', () => {
    const p = payloadEntrante(negocio, ana, nuevoWamid(), marcaUnix(), { tipo: 'texto', texto: 'hola' });
    assert.ok(chatwootEncuentraCanal(p, { numero: NUMERO, phoneNumberId: PNID }));
    assert.ok(!chatwootEncuentraCanal(p, { numero: NUMERO, phoneNumberId: '1' }), 'con otro phone_number_id no debe encontrarlo');
  });
});

describe('payload de entrada: lo que lee Chatwoot (oráculo)', () => {
  it('texto → contenido, contacto con nombre y +teléfono, source_id = wamid', () => {
    const w = nuevoWamid();
    const l = chatwootLee(payloadEntrante(negocio, ana, w, '1760000000', { tipo: 'texto', texto: 'hola, quiero información' }));
    assert.equal(l.tipo, 'mensaje');
    if (l.tipo !== 'mensaje') return;
    assert.equal(l.content, 'hola, quiero información');
    assert.equal(l.sourceId, w);
    assert.deepEqual(l.contacto, { nombre: 'Ana Prueba', telefono: '+573909990101' });
    assert.equal(l.adjunto, null);
  });

  it('imagen → adjunto image con el id de media y el pie como contenido', () => {
    const l = chatwootLee(payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'imagen', media, pie: 'mi foto' }));
    assert.ok(l.tipo === 'mensaje');
    assert.deepEqual(l.adjunto, { id: media.id, fileType: 'image' });
    assert.equal(l.content, 'mi foto');
  });

  it('nota de voz → adjunto audio', () => {
    const p = payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'audio', media: { ...media, mimeType: 'audio/ogg; codecs=opus' }, voz: true });
    const l = chatwootLee(p);
    assert.ok(l.tipo === 'mensaje');
    assert.deepEqual(l.adjunto, { id: media.id, fileType: 'audio' });
    assert.equal((p.entry[0]!.changes[0]!.value as any).messages[0].audio.voice, true); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it('documento → adjunto file con nombre de archivo', () => {
    const p = payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'documento', media, nombreArchivo: 'documento-prueba.pdf' });
    const l = chatwootLee(p);
    assert.ok(l.tipo === 'mensaje');
    assert.deepEqual(l.adjunto, { id: media.id, fileType: 'file' });
    assert.equal((p.entry[0]!.changes[0]!.value as any).messages[0].document.filename, 'documento-prueba.pdf'); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it('botón de plantilla → contenido = button.text y respuesta enlazada por context.id', () => {
    const plantilla = nuevoWamid();
    const l = chatwootLee(payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'boton', respondeA: plantilla, texto: 'Confirmar', payload: 'Confirmar' }));
    assert.ok(l.tipo === 'mensaje');
    assert.equal(l.messageType, 'button');
    assert.equal(l.content, 'Confirmar');
    assert.equal(l.inReplyToExternalId, plantilla);
    assert.equal(l.adjunto, null, 'un botón no es un adjunto');
  });

  it('respuesta interactiva → contenido = button_reply.title / list_reply.title', () => {
    const origen = nuevoWamid();
    const b = chatwootLee(payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'respuesta_interactiva', respondeA: origen, respuesta: { tipo: 'button_reply', id: 'tarde', titulo: 'Tarde' } }));
    assert.ok(b.tipo === 'mensaje');
    assert.equal(b.content, 'Tarde');
    assert.equal(b.inReplyToExternalId, origen);
    const l = chatwootLee(payloadEntrante(negocio, ana, nuevoWamid(), '1', { tipo: 'respuesta_interactiva', respondeA: origen, respuesta: { tipo: 'list_reply', id: 'x', titulo: 'Opción 4', descripcion: 'd' } }));
    assert.ok(l.tipo === 'mensaje');
    assert.equal(l.content, 'Opción 4');
  });
});

describe('estados', () => {
  it('sent/delivered/read → Chatwoot lee id y status', () => {
    const w = nuevoWamid();
    for (const s of ['sent', 'delivered', 'read'] as const) {
      const l = chatwootLee(payloadEstado(negocio, w, s, ana.waId, '1'));
      assert.deepEqual(l, { tipo: 'estado', id: w, status: s, externalError: null });
    }
  });

  it('failed → external_error «código: título»', () => {
    const l = chatwootLee(payloadEstado(negocio, 'wamid.x', 'failed', ana.waId, '1', { code: 131053, title: 'Unable to upload the media used in the message', details: 'x' }));
    assert.deepEqual(l, { tipo: 'estado', id: 'wamid.x', status: 'failed', externalError: '131053: Unable to upload the media used in the message' });
  });

  it('el estado lleva la misma envoltura que un mensaje (canal encontrado)', () => {
    assert.ok(chatwootEncuentraCanal(payloadEstado(negocio, 'wamid.x', 'sent', ana.waId, '1'), { numero: NUMERO, phoneNumberId: PNID }));
  });
});
