import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { ChatwootBot } from '../src/integraciones/chatwoot';
import { contenidoSexualExplicito } from '../src/motor/guardas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { ErrorDependencia } from '../src/nucleo/errores';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import {
  configuracionVision,
  diaDelNegocio,
  formatoDeImagen,
  imagenDeAdjunto,
  INSTRUCCION_VISION,
  LectorImagenes,
  leerRespuestaModelo,
  limpiarDescripcion,
  MARCA_SENSIBLE,
  NO_SE_PUDO_LEER,
  PLAZO_VISION_MS,
  type AdjuntoImagen,
  type AjustesVision,
  type ResultadoVision,
} from '../src/vision/lector-imagenes';

/**
 * AGN lectura de las fotos de los clientes. El servicio de verdad
 * (LectorImagenes) contra un doble HTTP local del gateway LiteLLM y, para la descarga, el
 * ChatwootBot de verdad (descargarDeChatwoot, el mismo de la nota de voz) contra un doble HTTP
 * local de Chatwoot. Ninguna prueba sale a la red.
 */

Logger.overrideLogger(false);

// ───────────────────────── imágenes de prueba (solo cabeceras) ─────────────────────────

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(100, 1)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x40, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(100, 2)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n', 'latin1'), Buffer.alloc(100, 3)]);

// ───────────────────────── dobles HTTP ─────────────────────────

interface Respuesta {
  estado?: number;
  cabeceras?: Record<string, string>;
  cuerpo?: Buffer | string | object;
  espera?: number;
}

async function servidorHttp(manejar: (metodo: string, ruta: string, cabeceras: IncomingHttpHeaders, cuerpo: Buffer) => Promise<Respuesta> | Respuesta) {
  const servidor = createServer((peticion, respuesta) => {
    const partes: Buffer[] = [];
    peticion.on('data', (d: Buffer) => partes.push(d));
    peticion.on('end', async () => {
      try {
        const r = await manejar(peticion.method ?? 'GET', peticion.url ?? '/', peticion.headers, Buffer.concat(partes));
        if (r.espera) await new Promise((ok) => setTimeout(ok, r.espera));
        const cuerpo = r.cuerpo === undefined ? '' : Buffer.isBuffer(r.cuerpo) || typeof r.cuerpo === 'string' ? r.cuerpo : JSON.stringify(r.cuerpo);
        const tipo = r.cuerpo !== undefined && !Buffer.isBuffer(r.cuerpo) && typeof r.cuerpo === 'object' ? { 'content-type': 'application/json' } : {};
        if (respuesta.destroyed) return;
        respuesta.writeHead(r.estado ?? 200, { ...tipo, ...r.cabeceras });
        respuesta.end(cuerpo);
      } catch (error) {
        respuesta.writeHead(500);
        respuesta.end(String(error));
      }
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  const { port } = servidor.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    cerrar: () =>
      new Promise<void>((ok) => {
        servidor.closeAllConnections();
        servidor.close(() => ok());
      }),
  };
}

interface PeticionGateway {
  ruta: string;
  autorizacion: string | undefined;
  cuerpo: {
    model: string;
    temperature: number;
    max_tokens: number;
    thinking?: { type: string };
    messages: { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] }[];
  };
}

/** Doble del gateway LiteLLM (/v1/chat/completions, compatible con OpenAI). */
async function dobleGateway() {
  const estado = {
    peticiones: [] as PeticionGateway[],
    modo: 'ok' as 'ok' | 'error' | 'lento',
    /** El `content` que devuelve el «modelo». */
    contenido: JSON.stringify({ tipo: 'otro', descripcion: 'Foto de un producto sobre una mesa, con etiqueta visible y fondo claro.', requiere_persona: false }) as string,
    usage: { prompt_tokens: 812, completion_tokens: 47 } as object | undefined,
  };
  const http = await servidorHttp((metodo, ruta, cabeceras, cuerpo): Respuesta => {
    if (metodo !== 'POST' || ruta !== '/v1/chat/completions') return { estado: 404 };
    estado.peticiones.push({ ruta, autorizacion: cabeceras['authorization'] as string | undefined, cuerpo: JSON.parse(cuerpo.toString('utf8')) });
    if (estado.modo === 'error') return { estado: 500, cuerpo: { error: { message: 'eco de la petición: data:image/png;base64,AAAA' } } };
    const respuesta = { id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: estado.contenido }, finish_reason: 'stop' }], ...(estado.usage ? { usage: estado.usage } : {}) };
    return estado.modo === 'lento' ? { espera: 400, cuerpo: respuesta } : { cuerpo: respuesta };
  });
  return { ...http, estado };
}

/** Doble de Chatwoot: solo Active Storage (como la nota de voz: redirección a disk con el host público). */
async function dobleChatwoot() {
  const estado = {
    descargas: [] as string[],
    noGuardadoAun: 0,
    imagen: JPEG as Buffer,
    tipo: 'image/jpeg',
  };
  const http = await servidorHttp((_metodo, ruta): Respuesta => {
    const url = new URL(ruta, 'http://x');
    const p = url.pathname;
    if (!p.startsWith('/rails/active_storage/')) return { estado: 404 };
    estado.descargas.push(`${p}${url.search}`);
    if (p.startsWith('/rails/active_storage/blobs/redirect/')) {
      if (estado.noGuardadoAun > 0) {
        estado.noGuardadoAun -= 1;
        return { estado: 404 };
      }
      return { estado: 302, cabeceras: { location: `https://chat.publico.example/rails/active_storage/disk/clave123/foto.jpg?disposition=inline` } };
    }
    if (p.startsWith('/rails/active_storage/disk/')) return { cuerpo: estado.imagen, cabeceras: { 'content-type': estado.tipo } };
    return { estado: 404 };
  });
  return { ...http, estado };
}

let gw: Awaited<ReturnType<typeof dobleGateway>>;
let cw: Awaited<ReturnType<typeof dobleChatwoot>>;

before(async () => {
  gw = await dobleGateway();
  cw = await dobleChatwoot();
});
after(async () => {
  await gw.cerrar();
  await cw.cerrar();
});
beforeEach(() => {
  gw.estado.peticiones = [];
  gw.estado.modo = 'ok';
  gw.estado.contenido = JSON.stringify({ tipo: 'otro', descripcion: 'Foto de un producto sobre una mesa, con etiqueta visible y fondo claro.', requiere_persona: false });
  gw.estado.usage = { prompt_tokens: 812, completion_tokens: 47 };
  cw.estado.descargas = [];
  cw.estado.noGuardadoAun = 0;
  cw.estado.imagen = JPEG;
  cw.estado.tipo = 'image/jpeg';
});

function configuracion(llm: Partial<Configuracion['llm']> = {}): Configuracion {
  return {
    chatwoot: { url: cw.url, cuentaId: '1', tokenBot: 'token-del-bot', secretoBot: 's', equipoEscaladoId: null, usuariosTecnicos: [], tokenLectura: null },
    llm: { modo: 'produccion', inboxesPrueba: [], url: gw.url, clave: 'clave-del-gateway', modelo: 'agente', tokensDia: 2_000_000, turnosConversacion: 20, ...llm },
  } as unknown as Configuracion;
}

const ENCENDIDA: AjustesVision = configuracionVision({ AGENTE_VISION: 'encendido' });

function lector(opciones: { ajustes?: AjustesVision; llm?: Partial<Configuracion['llm']>; chatwoot?: PuertoChatwoot } = {}): LectorImagenes {
  const c = configuracion(opciones.llm);
  const l = new LectorImagenes(c, opciones.chatwoot ?? new ChatwootBot(c), opciones.ajustes ?? ENCENDIDA);
  l.esperasDescargaMs = [5, 5];
  return l;
}

/** Como llega de Chatwoot: la URL con el host PÚBLICO (el agente solo usa su ruta). */
function adjunto(extra: Partial<AdjuntoImagen> = {}): AdjuntoImagen {
  return { url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/abc/foto.jpg', tipo: 'image/jpeg', bytes: JPEG.length, ...extra };
}

let siguiente = 1;
function mensaje(): string {
  siguiente += 1;
  return `m-${siguiente}`;
}

function leida(r: ResultadoVision) {
  assert.equal(r.estado, 'leida', JSON.stringify(r));
  return r as Extract<ResultadoVision, { estado: 'leida' }>;
}

/** Captura lo que el servicio escribe en el log mientras corre `fn`. */
async function conLog<T>(fn: () => Promise<T>): Promise<{ resultado: T; lineas: string[] }> {
  const lineas: string[] = [];
  const guardar = (m: unknown) => lineas.push(String(m));
  Logger.overrideLogger({ log: guardar, warn: guardar, error: guardar, debug: guardar, verbose: guardar, fatal: guardar });
  try {
    const resultado = await fn();
    return { resultado, lineas };
  } finally {
    Logger.overrideLogger(false);
  }
}

// ───────────────────────── pruebas ─────────────────────────

describe('la petición al gateway', () => {
  it('va al gateway del agente (modelo «agente», sin pensamiento) con texto + image_url en base64 con el tipo de los bytes', async () => {
    const r = leida(await lector().leer(mensaje(), adjunto()));
    assert.equal(gw.estado.peticiones.length, 1);
    const p = gw.estado.peticiones[0]!;
    assert.equal(p.autorizacion, 'Bearer clave-del-gateway');
    assert.equal(p.cuerpo.model, 'agente');
    assert.deepEqual(p.cuerpo.thinking, { type: 'disabled' });
    // 500, para que quepa también lo leído de un comprobante.
    assert.equal(p.cuerpo.max_tokens, 500);
    assert.equal(p.cuerpo.temperature, 0);
    assert.equal(p.cuerpo.messages[0]?.role, 'system');
    assert.equal(p.cuerpo.messages[0]?.content, INSTRUCCION_VISION);
    const usuario = p.cuerpo.messages[1];
    assert.equal(usuario?.role, 'user');
    assert.ok(Array.isArray(usuario?.content));
    const partes = usuario!.content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.deepEqual(partes.map((x) => x.type), ['text', 'image_url']);
    assert.ok(partes[0]?.text && partes[0].text.length > 0);
    const url = partes[1]?.image_url?.url ?? '';
    assert.match(url, /^data:image\/jpeg;base64,/);
    assert.deepEqual(Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64'), JPEG, 'la imagen va entera y tal cual la dio Chatwoot');
    assert.equal(r.formato, 'image/jpeg');
    assert.equal(r.tokensEntrada, 812);
    assert.equal(r.tokensSalida, 47);
  });

  it('T3: con otro proveedor principal usa su alias y no le envía los parámetros de DeepSeek (ni thinking ni temperature)', async () => {
    for (const proveedor of ['anthropic', 'openai', 'gemini'] as const) {
      gw.estado.peticiones = [];
      leida(await lector({ llm: { proveedor, modelo: `agente-${proveedor}` } }).leer(mensaje(), adjunto()));
      const cuerpo = gw.estado.peticiones[0]!.cuerpo as unknown as Record<string, unknown>;
      assert.equal(cuerpo['model'], `agente-${proveedor}`);
      assert.equal('thinking' in cuerpo, false, proveedor);
      assert.equal('temperature' in cuerpo, false, proveedor);
      assert.equal('reasoning_effort' in cuerpo, false, proveedor);
      assert.equal(cuerpo['max_tokens'], 500);
    }
  });

  it('el tipo del data URL sale de los bytes, no de lo que declara Chatwoot (PNG, GIF y WebP; octet-stream o vacío se aceptan)', async () => {
    for (const [bytes, tipo, declarado] of [
      [PNG, 'image/png', 'application/octet-stream'],
      [GIF, 'image/gif', null],
      [WEBP, 'image/webp', 'image/jpeg'],
    ] as const) {
      gw.estado.peticiones = [];
      cw.estado.imagen = bytes;
      leida(await lector().leer(mensaje(), adjunto({ tipo: declarado, bytes: bytes.length })));
      const partes = gw.estado.peticiones[0]!.cuerpo.messages[1]!.content as { type: string; image_url?: { url: string } }[];
      assert.ok(partes[1]?.image_url?.url.startsWith(`data:${tipo};base64,`), `${tipo}: ${partes[1]?.image_url?.url.slice(0, 30)}`);
    }
  });
});

describe('descarga por el mismo camino que la nota de voz', () => {
  it('va al origen interno de Chatwoot (no al host de data_url), sigue la redirección dentro de su origen y reintenta si aún no está guardada', async () => {
    cw.estado.noGuardadoAun = 1;
    leida(await lector().leer(mensaje(), adjunto()));
    assert.deepEqual(cw.estado.descargas, [
      '/rails/active_storage/blobs/redirect/abc/foto.jpg',
      '/rails/active_storage/blobs/redirect/abc/foto.jpg',
      '/rails/active_storage/disk/clave123/foto.jpg?disposition=inline',
    ]);
  });

  it('una URL fuera de Active Storage no se baja ni se lee (anti-SSRF de descargarDeChatwoot)', async () => {
    const r = await lector().leer(mensaje(), adjunto({ url: 'http://169.254.169.254/latest/meta-data' }));
    assert.deepEqual(r, { estado: 'no_se_pudo_leer', motivo: 'descarga', texto: NO_SE_PUDO_LEER });
    assert.equal(cw.estado.descargas.length, 0);
    assert.equal(gw.estado.peticiones.length, 0);
  });

  it('si nunca llega (404 en todos los intentos): no se pudo leer, sin llamar al modelo', async () => {
    cw.estado.noGuardadoAun = 10;
    const r = await lector().leer(mensaje(), adjunto());
    assert.equal(r.estado, 'no_se_pudo_leer');
    assert.equal((r as { motivo: string }).motivo, 'descarga');
    assert.equal(cw.estado.descargas.length, 3, 'un intento y dos reintentos, como la nota de voz');
    assert.equal(gw.estado.peticiones.length, 0);
  });

  it('el adjunto de imagen del webhook: file_type image con data_url http(s); otro tipo o sin URL, no', () => {
    assert.deepEqual(imagenDeAdjunto({ file_type: 'image', data_url: ' https://chat.x/rails/active_storage/blobs/redirect/a/f.jpg ', content_type: 'image/jpeg', file_size: 1234 }), {
      url: 'https://chat.x/rails/active_storage/blobs/redirect/a/f.jpg',
      tipo: 'image/jpeg',
      bytes: 1234,
    });
    assert.equal(imagenDeAdjunto({ file_type: 'audio', data_url: 'https://chat.x/rails/active_storage/a.ogg' }), null);
    assert.equal(imagenDeAdjunto({ file_type: 'image', data_url: 'ftp://x/a.jpg' }), null);
    assert.equal(imagenDeAdjunto({ file_type: 'image' }), null);
    assert.equal(imagenDeAdjunto({ file_type: 'image', data_url: `https://x/${'a'.repeat(2_100)}` }), null);
    assert.equal(imagenDeAdjunto(undefined), null);
  });
});

describe('el JSON del modelo se valida por código', () => {

  it('la descripción va limpia: sin corchetes, enlaces, correos, números largos ni edad exacta', () => {
    assert.equal(
      limpiarDescripcion('Comprobante [de] Bancolombia por $150.000 a la cuenta 123-456789-01, ref. 9876543210, contacto ana@ejemplo.invalid y www.x.co'),
      'Comprobante de Bancolombia por $150.000 a la cuenta [número], ref. [número], contacto [correo] y [enlace]',
    );
    assert.equal(limpiarDescripcion('Mujer de 35 años con manchas en la frente.'), 'Mujer con manchas en la frente.');
    assert.equal(limpiarDescripcion('Rostro de unos 30 a 40 años de edad, con ojeras.'), 'Rostro, con ojeras.');
    assert.equal(limpiarDescripcion('Teléfono +57 300 123 4567 en la captura.'), 'Teléfono [número] en la captura.');
    assert.equal(limpiarDescripcion('Pago de 1.500.000 pesos y otro de $ 2.300.000.'), 'Pago de 1.500.000 pesos y otro de $ 2.300.000.');
    assert.equal(limpiarDescripcion('Cédula 1.000.000.001 al reverso.'), 'Cédula [número] al reverso.');
    assert.equal(limpiarDescripcion('[]'), null);
  });
});

describe('topes', () => {
  it('tamaño: declarado por encima del tope, ni se baja; sin declarar y más grande, la descarga se corta; AGENTE_VISION_MAX_MB configurable', async () => {
    const chico = configuracionVision({ AGENTE_VISION: 'encendido', AGENTE_VISION_MAX_MB: '1' });
    assert.equal(chico.maxBytes, 1024 * 1024);
    let r = await lector({ ajustes: chico }).leer(mensaje(), adjunto({ bytes: 1024 * 1024 + 1 }));
    assert.deepEqual(r, { estado: 'no_se_pudo_leer', motivo: 'tamano', texto: NO_SE_PUDO_LEER });
    assert.equal(cw.estado.descargas.length, 0);

    cw.estado.imagen = Buffer.concat([JPEG, Buffer.alloc(1024 * 1024)]);
    r = await lector({ ajustes: chico }).leer(mensaje(), adjunto({ bytes: null }));
    assert.deepEqual(r, { estado: 'no_se_pudo_leer', motivo: 'tamano', texto: NO_SE_PUDO_LEER });
    assert.equal(gw.estado.peticiones.length, 0);

    // Con el tope por defecto (8 MB), esa misma imagen sí se lee.
    leida(await lector().leer(mensaje(), adjunto({ bytes: null })));
  });

  it('el tope de bytes se pasa a la descarga de Chatwoot', async () => {
    const pedidos: number[] = [];
    const puerto = { descargarAdjunto: async (_url: string, tope: number) => (pedidos.push(tope), { datos: JPEG, tipo: 'image/jpeg' }) } as unknown as PuertoChatwoot;
    leida(await lector({ chatwoot: puerto }).leer(mensaje(), adjunto()));
    assert.deepEqual(pedidos, [8 * 1024 * 1024]);
  });

  it('tiempo: si el gateway tarda más que el plazo, «no se pudo leer» (plazo); por defecto el plazo es 15 s', async () => {
    assert.equal(PLAZO_VISION_MS, 15_000);
    assert.equal(lector().plazoMs, 15_000);
    gw.estado.modo = 'lento';
    const l = lector();
    l.plazoMs = 100;
    const inicio = Date.now();
    const r = await l.leer(mensaje(), adjunto());
    assert.deepEqual(r, { estado: 'no_se_pudo_leer', motivo: 'plazo', texto: NO_SE_PUDO_LEER });
    // El motivo «plazo» ya prueba que no esperó la lectura (el gateway sí la habría devuelto a los 400 ms); el reloj, solo
    // como protección amplia (no depende de la carga de la máquina).
    assert.ok(Date.now() - inicio < 5_000, 'no espera a que el gateway responda');
  });

  it('tope diario: pasado AGENTE_VISION_IMAGENES_DIA se comporta como apagada (ni baja ni llama) y lo registra; al día siguiente (la ciudad) vuelve', async () => {
    const l = lector({ ajustes: configuracionVision({ AGENTE_VISION: 'encendido', AGENTE_VISION_IMAGENES_DIA: '2' }) });
    let reloj = Date.parse('2026-10-26T15:00:00Z');
    l.ahora = () => reloj;
    leida(await l.leer(mensaje(), adjunto()));
    leida(await l.leer(mensaje(), adjunto()));
    const descargas = cw.estado.descargas.length;
    const { resultado, lineas } = await conLog(() => l.leer(mensaje(), adjunto()));
    assert.deepEqual(resultado, { estado: 'apagada', motivo: 'tope_diario' });
    assert.equal(gw.estado.peticiones.length, 2);
    assert.equal(cw.estado.descargas.length, descargas, 'pasado el tope, ni se baja');
    assert.ok(lineas.some((x) => /tope diario de 2 imágenes/.test(x)), lineas.join(' | '));
    // 23:59 en la ciudad del negocio sigue siendo el mismo día; a las 00:00 de la ciudad del negocio (05:00 UTC) empieza otro.
    reloj = Date.parse('2026-10-27T04:59:00Z');
    assert.equal((await l.leer(mensaje(), adjunto())).estado, 'apagada');
    reloj = Date.parse('2026-10-27T05:00:00Z');
    leida(await l.leer(mensaje(), adjunto()));
    assert.equal(diaDelNegocio(Date.parse('2026-10-27T04:59:00Z')), '2026-10-26');
  });

  it('si el gateway rechaza la petición (HTTP 500), «no se pudo leer» y esa imagen no cuenta en el tope', async () => {
    const l = lector({ ajustes: configuracionVision({ AGENTE_VISION: 'encendido', AGENTE_VISION_IMAGENES_DIA: '1' }) });
    gw.estado.modo = 'error';
    assert.deepEqual(await l.leer(mensaje(), adjunto()), { estado: 'no_se_pudo_leer', motivo: 'gateway', texto: NO_SE_PUDO_LEER });
    gw.estado.modo = 'ok';
    leida(await l.leer(mensaje(), adjunto()));
  });

  it('formato: un PDF roto (aunque diga image/jpeg) no va al modelo; un tipo declarado que no es imagen ni PDF, ni se baja', async () => {
    // el PDF ya se lee (test/comprobantes-formatos.test.ts); este no tiene nada dentro: no se pudo convertir.
    cw.estado.imagen = PDF;
    assert.deepEqual(await lector().leer(mensaje(), adjunto()), { estado: 'no_se_pudo_leer', motivo: 'conversion', texto: NO_SE_PUDO_LEER });
    assert.equal(gw.estado.peticiones.length, 0);
    const antes = cw.estado.descargas.length;
    // image/heic sí se baja (se convierte); un Word antiguo declarado, no.
    assert.deepEqual(
      // un Word (docx) ya se lee (su texto); un Word antiguo (.doc), un audio o un video, no.
      await lector().leer(mensaje(), adjunto({ tipo: 'application/msword' })),
      { estado: 'no_se_pudo_leer', motivo: 'formato', texto: NO_SE_PUDO_LEER },
    );
    assert.equal(cw.estado.descargas.length, antes);
    assert.equal(formatoDeImagen(JPEG), 'image/jpeg');
    assert.equal(formatoDeImagen(PNG), 'image/png');
    assert.equal(formatoDeImagen(GIF), 'image/gif');
    assert.equal(formatoDeImagen(WEBP), 'image/webp');
    assert.equal(formatoDeImagen(PDF), null);
    assert.equal(formatoDeImagen(new Uint8Array()), null);
    assert.equal(formatoDeImagen(Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1'), Buffer.alloc(20)])), null, 'un RIFF que no es WEBP (WAV) no es imagen');
  });
});

describe('apagada por defecto y sin red', () => {
  let fetchOriginal: typeof fetch;
  let llamadas = 0;
  beforeEach(() => {
    fetchOriginal = globalThis.fetch;
    llamadas = 0;
    globalThis.fetch = (async () => {
      llamadas += 1;
      throw new Error('red prohibida en esta prueba');
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = fetchOriginal;
  });

  it('sin AGENTE_VISION (o «apagado»): apagada, sin bajar la imagen y sin ninguna petición de red', async () => {
    let descargas = 0;
    const puerto = { descargarAdjunto: async () => (descargas += 1, { datos: JPEG, tipo: 'image/jpeg' }) } as unknown as PuertoChatwoot;
    for (const entorno of [{}, { AGENTE_VISION: '' }, { AGENTE_VISION: 'apagado' }, { AGENTE_VISION: ' APAGADO ' }]) {
      const l = new LectorImagenes(configuracion(), puerto, configuracionVision(entorno));
      assert.deepEqual(await l.leer(mensaje(), adjunto()), { estado: 'apagada', motivo: 'interruptor' });
      assert.equal(l.activaPara(null), false);
    }
    // Sin ajustes inyectados lee process.env: en las pruebas no hay AGENTE_VISION.
    const porEntorno = new LectorImagenes(configuracion(), puerto);
    assert.equal(porEntorno.ajustes.encendida, false);
    assert.deepEqual(await porEntorno.leer(mensaje(), adjunto()), { estado: 'apagada', motivo: 'interruptor' });
    assert.equal(descargas, 0);
    assert.equal(llamadas, 0);
  });


  it('configuración: por defecto apagada, 8 MB y 300 al día; valores raros hacen fallar el arranque (también apagada)', () => {
    // `soloPanel`: con «panel» la enciende y la apaga el negocio (interruptores-crm.test.ts); sin variable, no.
    assert.deepEqual(configuracionVision({}), { encendida: false, soloPanel: false, maxMb: 8, maxBytes: 8 * 1024 * 1024, imagenesDia: 300 });
    assert.equal(configuracionVision({ AGENTE_VISION: 'Encendido' }).encendida, true);
    assert.equal(configuracionVision({ AGENTE_VISION_MAX_MB: '16' }).maxMb, 16);
    for (const entorno of [
      { AGENTE_VISION: 'si' },
      { AGENTE_VISION: 'produccion' },
      { AGENTE_VISION_MAX_MB: '0' },
      { AGENTE_VISION_MAX_MB: '17' },
      { AGENTE_VISION_MAX_MB: '8.5' },
      { AGENTE_VISION_MAX_MB: 'ocho' },
      { AGENTE_VISION_IMAGENES_DIA: '0' },
      { AGENTE_VISION_IMAGENES_DIA: '-1' },
      { AGENTE_VISION_IMAGENES_DIA: '300.0' },
    ]) {
      assert.throws(() => configuracionVision(entorno), /AGENTE_VISION/, JSON.stringify(entorno));
    }
  });

});

describe('datos: nada se guarda y el log no lleva la descripción', () => {
  it('el servicio no escribe en disco ni en la base: no importa fs, ni la base, ni Redis, y no los recibe', () => {
    const fuente = readFileSync(join(__dirname, '..', 'src', 'vision', 'lector-imagenes.ts'), 'utf8');
    assert.doesNotMatch(fuente, /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs|writeFile|createWriteStream|BaseDatos|base-datos|ioredis|rafaga|historial|\.query\(/);
    // El constructor solo recibe la configuración, el puerto de Chatwoot y los ajustes.
    const constructor = /constructor\(([\s\S]*?)\)\s*\{/.exec(fuente.slice(fuente.indexOf('export class LectorImagenes')))?.[1] ?? '';
    assert.match(constructor, /configuracion: Configuracion/);
    assert.deepEqual(constructor.match(/private readonly \w+|ajustes\?/g), ['private readonly configuracion', 'private readonly chatwoot', 'ajustes?']);
  });

  it('lo leído se recuerda solo 10 min en memoria (un reintento no paga dos veces); el resultado no lleva la imagen', async () => {
    const l = lector();
    let reloj = Date.now();
    l.ahora = () => reloj;
    const id = mensaje();
    const r1 = leida(await l.leer(id, adjunto()));
    const r2 = await l.leer(id, adjunto());
    assert.equal(r2, r1);
    assert.equal(gw.estado.peticiones.length, 1);
    assert.ok(!JSON.stringify(r1).includes(JPEG.toString('base64').slice(0, 40)));
    reloj += 10 * 60_000 + 1;
    leida(await l.leer(id, adjunto()));
    assert.equal(gw.estado.peticiones.length, 2, 'pasados 10 min se olvidó');
  });

  it('dos lecturas a la vez del mismo mensaje hacen una sola petición', async () => {
    gw.estado.modo = 'lento';
    const l = lector();
    const id = mensaje();
    const [a, b] = await Promise.all([l.leer(id, adjunto()), l.leer(id, adjunto())]);
    assert.equal(a, b);
    assert.equal(gw.estado.peticiones.length, 1);
  });

  it('un error inesperado del puerto de Chatwoot no se propaga: «no se pudo leer»', async () => {
    const puerto = {
      descargarAdjunto: async () => {
        throw new ErrorDependencia('chatwoot', '401 al descargar el adjunto', 401);
      },
    } as unknown as PuertoChatwoot;
    assert.deepEqual(await lector({ chatwoot: puerto }).leer(mensaje(), adjunto()), { estado: 'no_se_pudo_leer', motivo: 'descarga', texto: NO_SE_PUDO_LEER });
    const sinDescarga = {} as PuertoChatwoot;
    assert.equal((await lector({ chatwoot: sinDescarga }).leer(mensaje(), adjunto())).estado, 'no_se_pudo_leer');
  });
});
