/**
 * los tres interruptores del negocio en el CRM (módulo IA, «Voz y fotos»): «Leer fotos que envía la
 * persona», «Escuchar notas de voz (transcribir)» y «Responder con notas de voz». Por defecto, los tres prendidos (lo de
 * antes). Apagado uno, NADA de ese tipo sale al proveedor: aquí un servidor espía hace de ElevenLabs y del gateway del
 * modelo y cuenta cada petición que le llega. El de las fotos, de punta a punta, en int-ag-vision-turno.test.ts.
 * Ninguna prueba sale a la red. Todo sintético.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { ConfiguracionIaEnCaliente, interruptoresDeVoz, leerConfiguracionIa, type FuenteConfiguracionIa } from '../src/nucleo/config-ia';
import { configuracionVoz, type Configuracion } from '../src/nucleo/configuracion';
import { textoGraciasAdjunto, MOTIVO_ADJUNTO_ARCHIVO } from '../src/turnos/decidir';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { LectorImagenes } from '../src/vision/lector-imagenes';
import { Voz } from '../src/voz/elevenlabs';
import { basePGlite } from './apoyo';
import { correrConCola, type NombreConfiguracion, type PasoEscenario } from './e-buf-escenario';

Logger.overrideLogger(false);

/** El espía: cualquier petición cuenta (ElevenLabs TTS y STT, el gateway del modelo). Responde 500: aquí solo se cuenta. */
async function servidorEspia() {
  const rutas: string[] = [];
  const servidor = createServer((peticion, respuesta) => {
    peticion.resume();
    peticion.on('end', () => {
      rutas.push(`${peticion.method} ${peticion.url}`);
      respuesta.writeHead(500, { 'content-type': 'application/json' });
      respuesta.end('{"error":"espia"}');
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    rutas,
    cerrar: () =>
      new Promise<void>((ok) => {
        servidor.closeAllConnections();
        servidor.close(() => ok());
      }),
  };
}

let espia: Awaited<ReturnType<typeof servidorEspia>>;
let base: Awaited<ReturnType<typeof basePGlite>>;
before(async () => {
  espia = await servidorEspia();
  base = await basePGlite();
});
after(async () => {
  await espia.cerrar();
  await base.pg.close();
});

/** Una Voz de verdad, encendida en el entorno (TTS y STT), contra el espía; los interruptores del panel, los que se pidan. */
function vozDePrueba(panel: { transcribir: boolean; responderConVoz: boolean }): Voz {
  const configuracion = {
    voz: configuracionVoz({
      AGENTE_VOZ: 'produccion',
      AGENTE_VOZ_TRANSCRIPCION: 'encendido',
      ELEVENLABS_API_KEY: 'clave-de-prueba',
      ELEVENLABS_VOICE_ID: 'voz-de-prueba',
      ELEVENLABS_URL: espia.url,
    }),
    llm: { url: null, clave: null },
  } as unknown as Configuracion;
  const voz = new Voz(base.db as unknown as BaseDatos, configuracion);
  voz.plazoTtsMs = 300;
  voz.plazoSttMs = 300;
  voz.interruptoresDelPanel = () => panel;
  return voz;
}

const AUDIO = { datos: new Uint8Array(Buffer.from('OggS-nota-de-prueba')), tipo: 'audio/ogg' };

describe('la configuración del CRM: tres interruptores, prendidos por defecto', () => {
  it('sin valor (o un CRM anterior que no los manda): los tres prendidos, como antes', () => {
    assert.deepEqual(interruptoresDeVoz(leerConfiguracionIa({})), { leerFotos: true, transcribir: true, responderConVoz: true });
    assert.deepEqual(interruptoresDeVoz(leerConfiguracionIa({ voz: { transcripcion: null } })), { leerFotos: true, transcribir: true, responderConVoz: true });
  });

  it('apagados en la publicada: apagados; un valor que no es sí o no, por defecto', () => {
    const apagados = leerConfiguracionIa({ voz: { leerFotos: false, transcripcion: false, responderConVoz: false } });
    assert.deepEqual(interruptoresDeVoz(apagados), { leerFotos: false, transcribir: false, responderConVoz: false });
    assert.deepEqual(interruptoresDeVoz(leerConfiguracionIa({ voz: { leerFotos: 'no' } })).leerFotos, true);
  });

  it('`alDia` pregunta con el ETag: un cambio publicado vale en el siguiente mensaje; tras un fallo del CRM, sigue la última sin esperar', async () => {
    const estado = { version: 1, leerFotos: true, pedidas: 0, falla: false };
    const fuente: FuenteConfiguracionIa = {
      async configuracionIa(_e, etag) {
        estado.pedidas += 1;
        if (estado.falla) throw new Error('CRM caído (doble)');
        const propio = `"v${estado.version}"`;
        if (etag === propio) return { estado: 304 };
        return { estado: 200, cuerpo: { version: estado.version, voz: { leerFotos: estado.leerFotos } }, etag: propio };
      },
    };
    const config = new ConfiguracionIaEnCaliente(fuente);
    assert.equal(interruptoresDeVoz(await config.alDia()).leerFotos, true);
    assert.equal(interruptoresDeVoz(await config.alDia()).leerFotos, true, '304: la misma');
    estado.version = 2;
    estado.leerFotos = false;
    assert.equal(interruptoresDeVoz(await config.alDia()).leerFotos, false, 'la nueva versión, apagada');
    estado.falla = true;
    const antes = estado.pedidas;
    assert.equal(interruptoresDeVoz(await config.alDia()).leerFotos, false, 'CRM caído: la última leída');
    await config.alDia();
    assert.equal(estado.pedidas, antes + 1, 'tras el fallo no vuelve a preguntar en cada mensaje');
  });
});

describe('«Escuchar notas de voz»: apagado, el audio no sale al proveedor', () => {
  it('prendido: el audio se baja y va a la transcripción (el espía lo recibe)', async () => {
    espia.rutas.length = 0;
    const voz = vozDePrueba({ transcribir: true, responderConVoz: true });
    let bajadas = 0;
    await voz.transcripcionDe('m-prendido', async () => ((bajadas += 1), AUDIO));
    assert.equal(bajadas, 1);
    assert.ok(espia.rutas.some((r) => r.includes('/v1/speech-to-text')), espia.rutas.join());
  });

  it('apagado: `escucha` es falso, ni se baja el audio ni sale nada (aunque el entorno lo tenga encendido)', async () => {
    espia.rutas.length = 0;
    const voz = vozDePrueba({ transcribir: false, responderConVoz: true });
    assert.equal(voz.activa, true, 'la voz del entorno sigue encendida');
    assert.equal(voz.escucha, false);
    let bajadas = 0;
    assert.equal(await voz.transcripcionDe('m-apagado', async () => ((bajadas += 1), AUDIO)), null);
    assert.equal(await voz.transcribir(AUDIO.datos, AUDIO.tipo), null);
    assert.equal(bajadas, 0);
    assert.deepEqual(espia.rutas, []);
    assert.equal(voz.habla, true, 'responder con voz es otro interruptor');
  });
});

describe('«Responder con notas de voz»: apagado, ninguna voz sale (responde por escrito)', () => {
  it('prendido: la voz sintética llega al proveedor', async () => {
    espia.rutas.length = 0;
    const voz = vozDePrueba({ transcribir: true, responderConVoz: true });
    await voz.sintetizar('Hola, con gusto te ayudo.');
    assert.ok(espia.rutas.some((r) => r.includes('/v1/text-to-speech/')), espia.rutas.join());
  });

  it('apagado: `habla` es falso; ni la voz sintética ni la nota del turno llaman a nadie', async () => {
    espia.rutas.length = 0;
    const voz = vozDePrueba({ transcribir: true, responderConVoz: false });
    assert.equal(voz.habla, false);
    assert.equal(voz.escucha, true, 'escuchar es otro interruptor');
    assert.equal(await voz.sintetizar('Hola, con gusto te ayudo.'), null);
    assert.equal(
      await voz.notaDelTurno({ conversacionId: '9287', turnoId: '00000000-0000-0000-0000-000000000332', respuesta: 'Hola, con gusto te ayudo.', voz: 'Hola, con gusto te ayudo.', motivo: null, flags: [], forzar: true }),
      null,
    );
    assert.deepEqual(espia.rutas, []);
  });
});

describe('«Leer fotos»: la última puerta del lector', () => {
  it('apagado: `activaPara` es falso y `leer` responde «apagada» sin bajar la foto ni llamar al modelo', async () => {
    espia.rutas.length = 0;
    let bajadas = 0;
    const chatwoot = {
      async descargarAdjunto() {
        bajadas += 1;
        return { datos: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), tipo: 'image/jpeg' };
      },
    } as unknown as PuertoChatwoot;
    const configuracion = { llm: { modo: 'produccion', url: espia.url, clave: 'sk-doble', modelo: 'agente', inboxesPrueba: [] } } as unknown as Configuracion;
    const lector = new LectorImagenes(configuracion, chatwoot, { encendida: true, maxMb: 8, maxBytes: 8 * 1024 * 1024, imagenesDia: 300 });
    lector.permitidaDelPanel = () => false;
    assert.equal(lector.activaPara('3'), false);
    assert.deepEqual(await lector.leer('m-foto', { url: 'https://chatwoot.invalid/foto.jpg', tipo: 'image/jpeg', bytes: 7 }), { estado: 'apagada', motivo: 'panel' });
    assert.equal(bajadas, 0);
    assert.deepEqual(espia.rutas, []);
  });
});

describe('de punta a punta: una nota de voz con «Escuchar notas de voz» apagado en el CRM', () => {
  const NOTA: PasoEscenario[] = [{ conversacion: '9287', texto: '', enS: 0, audio: true }];
  /** El CRM doble publica `voz.transcripcion`. */
  const crmCon = (transcripcion: boolean | null) =>
    ({
      configuracionIa: async (_e: string, etag: string | null) =>
        etag === '"v1"' ? { estado: 304 as const } : { estado: 200 as const, cuerpo: { version: 1, estado: 'publicada', voz: { transcripcion } }, etag: '"v1"' },
    }) as unknown as Partial<PuertoCrm>;

  for (const nombre of ['produccion', 'defecto'] as NombreConfiguracion[]) {
    it(`${nombre} · apagado: ni se baja ni sale al proveedor; agradece el audio y pasa a una persona con nota interna`, async () => {
      espia.rutas.length = 0;
      let bajadas = 0;
      const descargarAdjunto = (async () => ((bajadas += 1), AUDIO)) as PuertoChatwoot['descargarAdjunto'];
      // La Voz real, con su interruptor enlazado por CasosTurno a lo publicado en el CRM.
      const voz = vozDePrueba({ transcribir: true, responderConVoz: true });
      const r = await correrConCola(nombre, NOTA, { voz, descargarAdjunto, crmExtra: crmCon(false) });
      assert.equal(bajadas, 0, 'el audio ni se baja');
      assert.deepEqual(espia.rutas, [], 'nada sale al proveedor');
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_ADJUNTO_ARCHIVO }]);
      const enviados = r.m.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
      assert.ok(enviados[0]!.includes(textoGraciasAdjunto(['audio'])), enviados.join(' | '));
      assert.ok(!enviados.some((t) => /te (paso|comunico)|una persona te|te (va|van) a (escribir|llamar|contactar)/i.test(t)), 'sin anunciar el traspaso ni prometer contacto');
      assert.equal(r.m.llamadas.filter((l) => l.metodo === 'nota').length, 1, 'nota interna');
      assert.equal(voz.escucha, false, 'CasosTurno enlazó el interruptor de la publicada');
    });
  }

  it('prendido: el audio se baja y va a transcribir, como hoy', async () => {
    espia.rutas.length = 0;
    let bajadas = 0;
    const descargarAdjunto = (async () => ((bajadas += 1), AUDIO)) as PuertoChatwoot['descargarAdjunto'];
    const voz = vozDePrueba({ transcribir: false, responderConVoz: true });
    await correrConCola('defecto', NOTA, { voz, descargarAdjunto, crmExtra: crmCon(true) });
    assert.equal(bajadas, 1);
    assert.ok(espia.rutas.some((r) => r.includes('/v1/speech-to-text')), espia.rutas.join());
  });
});
