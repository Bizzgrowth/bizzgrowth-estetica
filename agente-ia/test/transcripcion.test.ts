/**
 * (notas de voz): el proveedor de la transcripción, configurable, con ElevenLabs (el de hoy) como respaldo. Sin red real:
 * el servicio Whisper propio y el gateway son dobles HTTP; el audio es la nota de prueba (sintética) si está, o bytes OGG.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cadenaStt, configuracionStt, TranscripcionGemini, TranscripcionLocal, transcribirConRespaldo, type ProveedorTranscripcion } from '../src/voz/transcripcion';

/** Una nota de voz: la de la carpeta de pruebas si existe; si no, una cabecera OGG mínima (el doble no la decodifica). */
function nota(): Uint8Array {
  const ruta = join(__dirname, 'evaluacion', 'nota.ogg');
  return existsSync(ruta) ? new Uint8Array(readFileSync(ruta)) : new Uint8Array(Buffer.from('OggS\0\x02prueba', 'binary'));
}
const silencio = { warn: () => undefined, log: () => undefined };

describe('proveedor de la transcripción', () => {
  it('se configura por entorno; un valor raro deja ElevenLabs', () => {
    assert.equal(configuracionStt({}).proveedor, 'elevenlabs');
    assert.equal(configuracionStt({ AGENTE_STT_PROVEEDOR: 'local' }).local.url, 'http://whisper:8000');
    const avisos: string[] = [];
    assert.equal(configuracionStt({ AGENTE_STT_PROVEEDOR: 'otro' }, (a) => avisos.push(a)).proveedor, 'elevenlabs');
    assert.equal(avisos.length, 1);
  });

  it('el Whisper propio recibe el audio con el modelo y el idioma, y su texto entra tal cual (recortado)', async () => {
    const vistos: { url: string; campos: Record<string, unknown> }[] = [];
    const local = new TranscripcionLocal(configuracionStt({ AGENTE_STT_PROVEEDOR: 'local', AGENTE_STT_URL: 'http://whisper:8000/' }), silencio);
    local.pedir = (async (url: string, init: { body: FormData }) => {
      const campos: Record<string, unknown> = {};
      for (const [k, v] of init.body.entries()) campos[k] = typeof v === 'string' ? v : `archivo:${(v as File).name}`;
      vistos.push({ url, campos });
      return new Response(JSON.stringify({ text: '  hola,   quiero agendar   una asesoría  ' }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.equal(await local.transcribir(nota(), 'audio/ogg; codecs=opus'), 'hola, quiero agendar una asesoría');
    assert.equal(vistos[0]!.url, 'http://whisper:8000/v1/audio/transcriptions');
    assert.deepEqual(vistos[0]!.campos, { file: 'archivo:nota.ogg', model: 'Systran/faster-whisper-small', language: 'es', response_format: 'json' });
  });

  it('si el principal falla, responde el respaldo (ElevenLabs); si ninguno, nada', async () => {
    const caido = new TranscripcionLocal(configuracionStt({ AGENTE_STT_PROVEEDOR: 'local' }), silencio);
    caido.pedir = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const eleven: ProveedorTranscripcion = { nombre: 'elevenlabs', transcribir: async () => 'texto de elevenlabs' };
    const r = await transcribirConRespaldo(cadenaStt('local', { local: caido, elevenlabs: eleven }), nota(), 'audio/ogg');
    assert.deepEqual(r, { texto: 'texto de elevenlabs', proveedor: 'elevenlabs' });
    const nadie = await transcribirConRespaldo(cadenaStt('local', { local: caido }), nota(), 'audio/ogg');
    assert.deepEqual(nadie, { texto: null, proveedor: null });
    assert.deepEqual(cadenaStt('elevenlabs', { local: caido, elevenlabs: eleven }).map((p) => p.nombre), ['elevenlabs']);
  });

  it('Gemini por el gateway: el audio como archivo y la orden de transcribir; sin gateway, nada', async () => {
    let cuerpo: { model: string; messages: { content: { type: string; file?: { file_data: string } }[] }[] } | null = null;
    const g = new TranscripcionGemini({ url: 'http://llm-gateway:4000', clave: 'sk-x' }, configuracionStt({}), silencio);
    g.pedir = (async (_url: string, init: { body: string }) => {
      cuerpo = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: '¿cuánto vale el plan premium?' } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.equal(await g.transcribir(nota(), 'audio/ogg'), '¿cuánto vale el plan premium?');
    assert.equal(cuerpo!.model, 'agente-gemini');
    assert.match(cuerpo!.messages[0]!.content[1]!.file!.file_data, /^data:audio\/ogg;base64,/);
    assert.equal(await new TranscripcionGemini({ url: null, clave: null }, configuracionStt({}), silencio).transcribir(nota(), 'audio/ogg'), null);
  });
});
