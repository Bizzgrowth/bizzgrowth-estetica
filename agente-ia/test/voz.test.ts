import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { ChatwootBot } from '../src/integraciones/chatwoot';
import { descargarDeChatwoot } from '../src/integraciones/http';
import { ErrorDependencia } from '../src/nucleo/errores';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { PuertoModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { AVISO_DATOS, TEXTO_INFORMACION_NEGOCIO } from '../src/motor/negocio';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { EsperarTurno, type Colas } from '../src/nucleo/colas';
import { cadaRespuestasDeVoz, configuracionMaterial, configuracionVoz, transcripcionDeVoz, type Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno, FLAG_NOTA_DE_VOZ, PASO_VOZ_ENVIADA, type TrabajoTurno } from '../src/turnos/casos-turno';
// AGN sin «Recibí tu archivo, pero no puedo abrir…»; un audio sin transcribir recibe el
// agradecimiento y pasa a contact center (lo escucha una asesora).
import { textoGraciasAdjunto } from '../src/turnos/decidir';
const AVISO_ADJUNTO = textoGraciasAdjunto(['audio']);
import { clasificar } from '../src/turnos/evento';
import type { PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { aceptaIdioma, Voz } from '../src/voz/elevenlabs';
import { duracionOggSegundos, esOggOpusMono, razonDeVoz, segundosEstimados, textoParaVoz } from '../src/voz/voz';
import { audioPermitido, FLAG_DATOS_AGENDA, FLAG_VOZ_CON_TEXTO, fueraDeLaVoz, textoParaReenviar } from '../src/voz/voz';
import { audioNoLeSirve, noPuedeEscuchar, preferenciaDeAudio, soloPreferenciaDeAudio } from '../src/motor/preferencia-audio';
import { normalizar } from '../src/motor/salida';
import { EsperarRafaga } from '../src/nucleo/colas';
import { PASO_VOZ_RECHAZADA } from '../src/turnos/casos-turno';
import { basePGlite, ecoDeLaGuia, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';
import { relojAgenda } from '../src/motor/agenda-tiempo';

// el reloj del horario de atención, fijo en horario (lunes, 10:00 en la ciudad del negocio). Si no, el
// texto de un traspaso dependería de la hora a la que se corren las pruebas (fuera de horario dice cuándo escribe una persona).
const relojAgendaAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => new Date('2026-10-26T15:00:00Z');
});
after(() => {
  relojAgenda.ahora = relojAgendaAntes;
});

/**
 * Notas de voz con ElevenLabs. Un turno de punta a punta con
 * PostgreSQL de verdad (PGlite), el ChatwootBot de verdad contra un doble HTTP
 * local de Chatwoot (multipart, descarga con redirección) y la clase Voz de
 * verdad contra un doble HTTP local de ElevenLabs. Nunca se llama a
 * ElevenLabs real.
 */

Logger.overrideLogger(false);

// ───────────────────────── audio de prueba ─────────────────────────

/** Una página OGG (sin CRC: el agente no lo comprueba). */
function paginaOgg(granulo: bigint, tipo: number, carga: Buffer): Buffer {
  const cabecera = Buffer.alloc(27);
  cabecera.write('OggS', 0, 'latin1');
  cabecera[4] = 0;
  cabecera[5] = tipo;
  cabecera.writeBigInt64LE(granulo, 6);
  cabecera.writeUInt32LE(1234, 14);
  cabecera.writeUInt32LE(0, 18);
  cabecera.writeUInt32LE(0, 22);
  cabecera[26] = 1;
  return Buffer.concat([cabecera, Buffer.from([carga.length]), carga]);
}

/** OGG/Opus con `canales` y `segundos` de duración (granule de la última página). */
function oggOpus(segundos = 3, canales = 1): Buffer {
  const cabezaOpus = Buffer.alloc(19);
  cabezaOpus.write('OpusHead', 0, 'latin1');
  cabezaOpus[8] = 1;
  cabezaOpus[9] = canales;
  cabezaOpus.writeUInt16LE(312, 10);
  cabezaOpus.writeUInt32LE(48_000, 12);
  return Buffer.concat([
    paginaOgg(0n, 2, cabezaOpus),
    paginaOgg(0n, 0, Buffer.from('OpusTags\0\0\0\0\0\0\0\0', 'latin1')),
    paginaOgg(BigInt(Math.round(segundos * 48_000)), 4, Buffer.alloc(40, 7)),
  ]);
}

/** WAV estéreo de 0,3 s (lo que NO es una nota de voz de WhatsApp): para la conversión con ffmpeg. */
function wavEstereo(): Buffer {
  const muestras = 4_800;
  const datos = Buffer.alloc(muestras * 4);
  for (let i = 0; i < muestras; i++) {
    const v = Math.round(Math.sin(i / 10) * 8_000);
    datos.writeInt16LE(v, i * 4);
    datos.writeInt16LE(v, i * 4 + 2);
  }
  const c = Buffer.alloc(44);
  c.write('RIFF', 0, 'latin1');
  c.writeUInt32LE(36 + datos.length, 4);
  c.write('WAVEfmt ', 8, 'latin1');
  c.writeUInt32LE(16, 16);
  c.writeUInt16LE(1, 20);
  c.writeUInt16LE(2, 22);
  c.writeUInt32LE(16_000, 24);
  c.writeUInt32LE(64_000, 28);
  c.writeUInt16LE(4, 32);
  c.writeUInt16LE(16, 34);
  c.write('data', 36, 'latin1');
  c.writeUInt32LE(datos.length, 40);
  return Buffer.concat([c, datos]);
}

const FFMPEG = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// ───────────────────────── dobles HTTP ─────────────────────────

/** Orden de lo que pasa en los dobles (TTS respondida, relectura de la conversación). */
const eventos: string[] = [];
/** Respuestas retenidas hasta que la prueba las suelta (para simular una TTS o una STT lentas sin vencer el plazo). */
const retenidas = new Map<string, () => void>();
function pausa(clave: string): Promise<void> {
  return new Promise((ok) => retenidas.set(clave, ok));
}
function soltar(clave: string): void {
  retenidas.get(clave)?.();
  retenidas.delete(clave);
}
async function esperarHasta(condicion: () => boolean, ms = 3_000): Promise<void> {
  const fin = Date.now() + ms;
  while (!condicion()) {
    if (Date.now() > fin) throw new Error('la condición no se cumplió a tiempo');
    await new Promise((ok) => setTimeout(ok, 5));
  }
}

interface Respuesta {
  estado?: number;
  cabeceras?: Record<string, string>;
  cuerpo?: Buffer | string | object;
  /** Milisegundos antes de responder (para vencer plazos). */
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
    cerrar: () => new Promise<void>((ok) => { servidor.closeAllConnections(); servidor.close(() => ok()); }),
  };
}

async function formulario(cabeceras: IncomingHttpHeaders, cuerpo: Buffer): Promise<FormData> {
  return new Response(new Uint8Array(cuerpo), { headers: { 'content-type': String(cabeceras['content-type']) } }).formData();
}

interface PeticionTts { voz: string; formato: string | null; clave: string | undefined; cuerpo: { text: string; model_id: string; language_code?: string; voice_settings?: unknown } }
interface PeticionStt { clave: string | undefined; campos: Record<string, string>; archivo: { tipo: string; nombre: string; bytes: Buffer } | null }

/** Doble de ElevenLabs: TTS y STT con el comportamiento que pida la prueba. */
async function dobleElevenLabs() {
  const estado = {
    tts: [] as PeticionTts[],
    stt: [] as PeticionStt[],
    modoTts: 'ok' as 'ok' | 'error' | 'lento' | 'pausado' | 'wav' | 'estereo',
    modoStt: 'ok' as 'ok' | 'error' | 'lento' | 'pausado',
    /** Se ejecuta justo antes de responder la TTS (una asesora que toma la conversación mientras tanto). */
    alResponderTts: null as (() => void) | null,
    transcripcion: '¿Dónde queda el negocio?',
    duracion: 3.2 as number | null,
  };
  const http = await servidorHttp(async (metodo, ruta, cabeceras, cuerpo): Promise<Respuesta> => {
    const url = new URL(ruta, 'http://x');
    if (metodo === 'POST' && url.pathname.startsWith('/v1/text-to-speech/')) {
      estado.tts.push({ voz: decodeURIComponent(url.pathname.split('/').at(-1) ?? ''), formato: url.searchParams.get('output_format'), clave: cabeceras['xi-api-key'] as string | undefined, cuerpo: JSON.parse(cuerpo.toString('utf8')) });
      if (estado.modoTts === 'error') return { estado: 500, cuerpo: { detail: 'error' } };
      if (estado.modoTts === 'lento') return { espera: 600, cuerpo: oggOpus(), cabeceras: { 'content-type': 'audio/ogg' } };
      // Lenta pero dentro del plazo: la prueba decide cuándo responde (`soltar`).
      if (estado.modoTts === 'pausado') await pausa('tts');
      eventos.push('tts_respondida');
      estado.alResponderTts?.();
      if (estado.modoTts === 'wav') return { cuerpo: wavEstereo(), cabeceras: { 'content-type': 'audio/wav' } };
      if (estado.modoTts === 'estereo') return { cuerpo: oggOpus(2, 2), cabeceras: { 'content-type': 'audio/ogg' } };
      return { cuerpo: oggOpus(), cabeceras: { 'content-type': 'audio/ogg' } };
    }
    if (metodo === 'POST' && url.pathname === '/v1/speech-to-text') {
      const f = await formulario(cabeceras, cuerpo);
      const campos: Record<string, string> = {};
      let archivo: PeticionStt['archivo'] = null;
      for (const [k, v] of f.entries()) {
        if (typeof v === 'string') campos[k] = v;
        else archivo = { tipo: v.type, nombre: v.name, bytes: Buffer.from(await v.arrayBuffer()) };
      }
      estado.stt.push({ clave: cabeceras['xi-api-key'] as string | undefined, campos, archivo });
      if (estado.modoStt === 'error') return { estado: 503, cuerpo: { detail: 'ocupado' } };
      if (estado.modoStt === 'lento') return { espera: 600, cuerpo: { text: 'tarde' } };
      if (estado.modoStt === 'pausado') await pausa('stt');
      return { cuerpo: { text: estado.transcripcion, language_code: 'spa', ...(estado.duracion === null ? {} : { audio_duration_secs: estado.duracion }) } };
    }
    return { estado: 404 };
  });
  return { ...http, estado };
}

interface MensajeCw { tipo: 'texto' | 'voz' | 'nota'; contenido?: string; campos?: Record<string, string>; archivo?: { tipo: string; nombre: string; bytes: Buffer } }

/** Doble de Chatwoot (v4.17.1, lo que usa el bot): mensajes JSON y multipart, relectura, etiquetas, atributos y Active Storage. */
async function dobleChatwoot() {
  const estado = {
    mensajes: [] as MensajeCw[],
    etiquetas: [] as string[],
    descargas: [] as string[],
    /** Las primeras N descargas responden 404 (aún no guardado). */
    noGuardadoAun: 0,
    audio: oggOpus(3) as Buffer,
    fallarVoz: false,
    /** Estado que devuelve la relectura (H3). */
    estadoConversacion: 'pending',
    id: 9000,
  };
  const http = await servidorHttp(async (metodo, ruta, cabeceras, cuerpo): Promise<Respuesta> => {
    const url = new URL(ruta, 'http://x');
    const p = url.pathname;
    if (p.startsWith('/rails/active_storage/')) {
      estado.descargas.push(`${p}${url.search}`);
      if (p.startsWith('/rails/active_storage/blobs/redirect/')) {
        if (estado.noGuardadoAun > 0) {
          estado.noGuardadoAun -= 1;
          return { estado: 404 };
        }
        // Como Rails: Location absoluta, con el host público (el agente solo usa su ruta).
        return { estado: 302, cabeceras: { location: `https://chat.publico.example/rails/active_storage/disk/clave123/nota.ogg?disposition=inline` } };
      }
      if (p.startsWith('/rails/active_storage/disk/')) return { cuerpo: estado.audio, cabeceras: { 'content-type': 'audio/ogg' } };
      return { estado: 404 };
    }
    if (cabeceras['api_access_token'] !== 'token-del-bot') return { estado: 401 };
    if (metodo === 'GET' && /\/conversations\/\d+$/.test(p)) {
      eventos.push('relectura');
      return { cuerpo: { status: estado.estadoConversacion, meta: { assignee: null }, messages: [] } };
    }
    if (p.endsWith('/labels')) {
      if (metodo === 'POST') estado.etiquetas = (JSON.parse(cuerpo.toString('utf8')) as { labels: string[] }).labels;
      return { cuerpo: { payload: estado.etiquetas } };
    }
    if (p.endsWith('/custom_attributes') || p.endsWith('/toggle_status') || p.endsWith('/assignments')) return { cuerpo: {} };
    if (metodo === 'POST' && p.endsWith('/messages')) {
      const tipo = String(cabeceras['content-type'] ?? '');
      estado.id += 1;
      if (tipo.startsWith('multipart/form-data')) {
        if (estado.fallarVoz) return { estado: 422, cuerpo: { error: 'no' } };
        const f = await formulario(cabeceras, cuerpo);
        const campos: Record<string, string> = {};
        let archivo: MensajeCw['archivo'];
        for (const [k, v] of f.entries()) {
          if (typeof v === 'string') campos[k] = v;
          else if (k === 'attachments[]') archivo = { tipo: v.type, nombre: v.name, bytes: Buffer.from(await v.arrayBuffer()) };
        }
        estado.mensajes.push({ tipo: 'voz', campos, archivo });
      } else {
        const json = JSON.parse(cuerpo.toString('utf8')) as { content: string; private: boolean };
        estado.mensajes.push({ tipo: json.private ? 'nota' : 'texto', contenido: json.content });
      }
      return { cuerpo: { id: estado.id } };
    }
    return { estado: 404 };
  });
  return { ...http, estado };
}

// ───────────────────────── montaje ─────────────────────────

const PERSONA = '11111111-1111-4111-8111-111111111111';
/** El corte (kill switch) del CRM tal como lo devuelve `pausa()` al volver a mirarlo antes de enviar. */
const corte = { activo: false };
let base: Awaited<ReturnType<typeof basePGlite>>;
let eleven: Awaited<ReturnType<typeof dobleElevenLabs>>;
let cw: Awaited<ReturnType<typeof dobleChatwoot>>;

before(async () => {
  base = await basePGlite();
  eleven = await dobleElevenLabs();
  cw = await dobleChatwoot();
});
after(async () => {
  await eleven.cerrar();
  await cw.cerrar();
  await base.pg.close();
});

function contexto(): ContextoAgente {
  return {
    cuentaId: '1',
    persona: { tipo: 'lead', id: PERSONA, nombre: 'Laura Pérez', nueva: false },
    recurrente: false,
    // Tono personalizado: el motor pone el nombre en la respuesta (y no puede llegar a ElevenLabs).
    ajustes: { tono: 'personalizado', costoAsesoriaCop: 300000, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium para líneas de expresión.', precioReferenciaCop: 950000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

interface OpcionesMontaje {
  entorno?: Record<string, string>;
  /** Lo que redacta el modelo (con él, AGENTE_LLM=produccion). */
  modelo?: string;
  /** La conversación ya recibió su primer mensaje. */
  identificada?: boolean;
  /** el cerebro real cargado y AGENTE_CEREBRO_POR_CONFIRMAR=afirmar, como en producción. */
  cerebro?: CerebroAgente;
}

/**
 * la voz va en una de cada AGENTE_VOZ_CADA respuestas (3 por defecto). Las pruebas de la
 * mecánica de la TTS (qué texto va, plazos, fallos, topes) la piden en cada respuesta.
 */
const CADA_1 = { AGENTE_VOZ_CADA: '1' } as const;
/**
 * (E26): la transcripción tiene su propio interruptor, apagado por defecto. Las pruebas de la
 * mecánica de la STT (descarga, plazos, fallos, topes, recuerdo) la encienden.
 */
const STT = { AGENTE_VOZ_TRANSCRIPCION: 'encendido' } as const;
/**
 * la voz sintética solo sale cuando la respuesta explica algo (`contenidoDe`); el saludo
 * solo («hola») ya no la lleva. Las pruebas de la mecánica de la TTS preguntan dónde queda el negocio: la
 * respuesta (dirección y horario) es contenido y lleva voz cuando le toca.
 */
const CONTENIDO = '¿dónde quedan?';
/**
 * otra respuesta del motor con contenido y distinta de la dirección (el precio de un servicio: lo
 * define la asesoría). Desde la un audio nunca repite un texto ya enviado (huellas `explica:`), así que las
 * pruebas de la cuenta no repiten la misma explicación en las respuestas que llevan voz; las demás dicen «hola».
 */
const OTRO_CONTENIDO = '¿cuánto cuesta el plan premium?';

async function montar(opciones: OpcionesMontaje = {}) {
  await base.db.query('DELETE FROM turnos');
  await base.db.query('DELETE FROM conversaciones');
  await base.db.query('DELETE FROM consumo_voz');
  await base.db.query('DELETE FROM consumo_llm');
  if (opciones.identificada) {
    await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, identificada, consentimiento) VALUES (12, true, 'aceptado')`);
  }
  Object.assign(eleven.estado, { tts: [], stt: [], modoTts: 'ok', modoStt: 'ok', transcripcion: '¿Dónde queda el negocio?', duracion: 3.2, alResponderTts: null });
  Object.assign(cw.estado, { mensajes: [], etiquetas: [], descargas: [], noGuardadoAun: 0, audio: oggOpus(3), fallarVoz: false, estadoConversacion: 'pending' });
  eventos.length = 0;
  corte.activo = false;
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { url: cw.url, cuentaId: '1', tokenBot: 'token-del-bot', secretoBot: 's', equipoEscaladoId: null, usuariosTecnicos: [], tokenLectura: null },
    llm: { modo: opciones.modelo ? 'produccion' : 'apagado', inboxesPrueba: [], url: 'http://llm-gateway:4000', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
    voz: configuracionVoz({
      AGENTE_VOZ: 'produccion',
      ELEVENLABS_API_KEY: 'clave-de-prueba',
      ELEVENLABS_VOICE_ID: 'voz-latina-1',
      ELEVENLABS_URL: eleven.url,
      // D-A1: a una nota de voz del cliente, siempre audio (sin azar); el azar tiene sus pruebas (voz-natural).
      AGENTE_VOZ_PROBABILIDAD_AUDIO: '100',
      ...opciones.entorno,
    }),
    ...(opciones.cerebro ? { porConfirmar: 'afirmar', material: configuracionMaterial({}) } : {}),
  } as unknown as Configuracion;
  const db = base.db as unknown as BaseDatos;
  const crm: PuertoCrm = {
    contexto: async () => contexto(),
    pausa: async () => ({ global: corte.activo, cuenta: false, canal: false }),
    registrarConsentimiento: async () => undefined,
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
  };
  const modelo: PuertoModelo = {
    async completar(m) {
      return { mensaje: { role: 'assistant', content: opciones.modelo ?? ecoDeLaGuia(m) }, tokensEntrada: 100, tokensSalida: 50 };
    },
  };
  const conocimiento = { buscar: async () => [] } as unknown as Conocimiento;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo, opciones.cerebro);
  const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined }, 40);
  const colas = { registrar: () => undefined, encolar: async () => undefined } as unknown as Colas;
  /** Una instancia del servicio (un proceso): la segunda empieza sin nada en memoria (un reinicio). */
  const instancia = () => {
    const voz = new Voz(db, configuracion);
    voz.plazoTtsMs = 300;
    voz.plazoSttMs = 300;
    const casos = new CasosTurno(db, colas, configuracion, new ChatwootBot(configuracion), crm, agente, rafaga as never, voz);
    casos.recomprobacionVitalMs = 0;
    casos.esperasDescargaMs = [5, 5];
    return { casos, voz };
  };
  return { ...instancia(), instancia, configuracion, rafaga, agente };
}

let siguienteId = 600;
const trabajo = (cambios: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
  mensajeId: String(++siguienteId),
  conversacionId: '12',
  texto: 'hola',
  estadoChatwoot: 'pending',
  telefono: '+573001112233',
  contactoId: '7',
  nombre: 'Laura Pérez',
  inboxId: '9',
  creadoEn: new Date().toISOString(),
  ...cambios,
});

/**
 * D-A1 (EVAL-REV, «solo si el cliente manda audio»): un mensaje que es una nota de voz del cliente ya
 * transcrita (lo que deja la STT: el texto y `transcrito`). Es lo que abre la voz; un texto escrito va solo en texto.
 */
const deVoz = (cambios: Partial<TrabajoTurno> = {}): TrabajoTurno => trabajo({ ...cambios, transcrito: true });

const notaDeVozEntrante = (cambios: Partial<TrabajoTurno> = {}) =>
  trabajo({
    texto: '',
    adjunto: ['audio'],
    audio: { url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/firmado/nota.ogg?disposition=inline', tipo: 'audio/ogg', bytes: 400 },
    ...cambios,
  });

const visibles = () => cw.estado.mensajes.filter((m) => m.tipo !== 'nota');
/**
 * D-A1: lo que se le dijo en la respuesta `i` (0 la primera): su texto o, si salió solo como nota de voz, el
 * texto que quedó en la nota privada para la asesora.
 */
const dicho = (i: number): string => {
  const m = visibles()[i];
  if (m?.tipo !== 'voz') return m?.contenido ?? '';
  const notas = cw.estado.mensajes.filter((x) => x.tipo === 'nota' && (x.contenido ?? '').startsWith('Agente de IA: esta respuesta salió solo como nota de voz'));
  const enVoz = visibles().slice(0, i + 1).filter((x) => x.tipo === 'voz').length;
  return notas[enVoz - 1]?.contenido ?? '';
};
const flagsDe = async (mensajeId: string) =>
  ((await base.db.query(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = ${Number(mensajeId)}`)).rows[0] as { flags: string[] } | undefined)?.flags ?? [];
const consumo = async () =>
  ((await base.db.query('SELECT tts_peticiones, tts_caracteres, stt_peticiones, stt_segundos FROM consumo_voz')).rows[0] as Record<string, number> | undefined) ?? null;

/** Lo que nunca puede ir a ElevenLabs TTS: el nombre del cliente, su teléfono, el enlace del aviso de datos. */
function sinDatosPersonales(texto: string) {
  for (const prohibido of [/laura/i, /p[eé]rez/i, /3001112233/, /https?:/i, /\[[A-Z]+\]/]) assert.doesNotMatch(texto, prohibido, `«${texto}» lleva ${prohibido}`);
}

// ───────────────────────── pruebas ─────────────────────────

describe('notas de voz: respuesta del agente (TTS)', () => {

  it('lo que redacta el modelo (N=1): texto con el nombre restaurado y nota de voz hecha del texto SIN restaurar', async () => {
    const largo =
      'Claro, [NOMBRE]. En el negocio hacemos una asesoría con el profesional antes de cualquier servicio, para conocer lo que buscas y explicarte con calma las opciones que tenemos. ' +
      'La asesoría es el primer paso y en ella resolvemos todas tus preguntas sobre el servicio y los tiempos. Si quieres, te ayudo a agendarla: cuéntame qué día y en qué franja te queda mejor.';
    const { casos } = await montar({ identificada: true, modelo: largo, entorno: CADA_1 });
    const r = await casos.procesar(deVoz({ texto: 'quiero saber del plan premium' }));
    assert.equal(r.estado, 'enviado');
    const v = visibles();
    assert.deepEqual(v.map((m) => m.tipo), ['voz'], '(C-06): solo el audio');
    assert.match(cw.estado.mensajes.find((m) => m.tipo === 'nota')?.contenido ?? '', /Claro, Laura\./, 'la nota privada lleva el texto con el nombre');
    const texto = eleven.estado.tts[0]?.cuerpo.text ?? '';
    assert.match(texto, /^Claro\. En el negocio/);
    sinDatosPersonales(texto);
  });

  it('primera defensa: lo que redacta el modelo deja para la voz su texto SIN restaurar (sin [NOMBRE] ni el nombre)', async () => {
    const { agente } = await montar({ identificada: true, modelo: 'Claro, [NOMBRE]. La asesoría es el primer paso y en ella resolvemos tus preguntas sobre el servicio. ¿Te ayudo a agendarla?' });
    const r = await agente.redactar({ conversacionId: '12', texto: 'quiero saber del plan premium', contexto: contexto(), respaldo: 'respaldo', nombreChatwoot: 'Laura Pérez' });
    assert.equal(r.redactadoPor, 'modelo');
    assert.match(r.texto, /^Claro, Laura\./);
    assert.equal(r.voz, 'Claro. La asesoría es el primer paso y en ella resolvemos tus preguntas sobre el servicio. ¿Te ayudo a agendarla?');
  });


  it('auditoría 3: si lo del modelo se rechaza y sale el texto fijo, nunca va a la voz lo que redactó el modelo', async () => {
    const { casos } = await montar({ modelo: 'Listo, [NOMBRE], tu cita quedó agendada para el lunes a las 3 p. m.', entorno: CADA_1 });
    const t = deVoz({ texto: 'quiero saber del plan premium' });
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    assert.ok((await flagsDe(t.mensajeId)).some((f) => f.startsWith('llm_rechazado_')), 'la verificación cambió el texto del modelo');
    assert.match(visibles()[0]?.contenido ?? '', /No puedo confirmar la cita por aquí/);
    assert.doesNotMatch(visibles()[0]?.contenido ?? '', /lunes|3 p\. m\.|agendada/i);
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto'], 'el texto fijo no explica nada: sin nota de voz');
    assert.equal(eleven.estado.tts.length, 0, 'nada de lo que redactó el modelo llega a ElevenLabs');
  });

  it('el nombre nunca llega a TTS aunque el modelo lo escriba en claro o con otro dato personal', async () => {
    const largo =
      'Hola Laura, con gusto te cuento. En el negocio hacemos una asesoría con el profesional antes de cualquier servicio, para conocer lo que buscas y explicarte con calma las opciones. ' +
      'Si hace falta, te escribimos a laura.perez@correo.com con los detalles. La asesoría es el primer paso y en ella resolvemos tus preguntas sobre el servicio y los tiempos. ¿Te ayudo a agendarla?';
    const { casos } = await montar({ identificada: true, modelo: largo, entorno: CADA_1 });
    await casos.procesar(deVoz({ texto: 'quiero saber del plan premium' }));
    assert.equal(eleven.estado.tts.length, 1);
    const texto = eleven.estado.tts[0]?.cuerpo.text ?? '';
    // (V-08): ya identificada, lo que redactó el modelo va sin el «Hola Laura…» del principio. (F1,
    // ): la voz calla la frase del correo, así que detrás del audio sale el texto completo (antes, C-06: solo el
    // audio y el texto en una nota privada que el cliente nunca veía).
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto']);
    assert.match(visibles()[1]?.contenido ?? '', /laura\.perez@correo\.com/, 'el cliente sí recibe lo que la voz no dice');
    sinDatosPersonales(texto);
    assert.doesNotMatch(texto, /correo\.com|te escribimos/);
    assert.match(texto, /La asesoría es el primer paso/);
  });

  it('auditoría 1: con la TTS lenta, la relectura de la conversación (H3) se hace DESPUÉS de que responda ElevenLabs', async () => {
    const { casos, voz } = await montar({ entorno: CADA_1 });
    voz.plazoTtsMs = 3_000;
    eleven.estado.modoTts = 'pausado';
    const turno = casos.procesar(deVoz({ texto: CONTENIDO }));
    await esperarHasta(() => retenidas.has('tts'));
    await new Promise((ok) => setTimeout(ok, 50));
    assert.ok(!eventos.includes('relectura'), 'mientras la TTS genera no se relee todavía');
    soltar('tts');
    assert.equal((await turno).estado, 'enviado');
    assert.deepEqual(eventos, ['tts_respondida', 'relectura']);
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto'], '(C-06): el audio y el aviso de datos');
  });

  it('auditoría 1: si una asesora toma la conversación mientras la TTS genera, no sale ni el texto ni el audio', async () => {
    const { casos } = await montar({ entorno: CADA_1 });
    eleven.estado.alResponderTts = () => {
      cw.estado.estadoConversacion = 'open';
    };
    const r = await casos.procesar(deVoz({ texto: CONTENIDO }));
    assert.equal(r.estado, 'omitido');
    assert.deepEqual(visibles(), []);
    assert.equal(eleven.estado.tts.length, 1);
  });

  it('si el corte se activa mientras la TTS genera, el turno queda cortado y no sale ni texto ni audio', async () => {
    const { casos } = await montar({ entorno: CADA_1 });
    eleven.estado.alResponderTts = () => {
      corte.activo = true;
    };
    const t = deVoz({ texto: CONTENIDO });
    const r = await casos.procesar(t);
    assert.deepEqual(r, { estado: 'escalado', motivo: 'pausa' });
    assert.deepEqual(visibles(), [], 'ni texto ni nota de voz');
    assert.equal(eleven.estado.tts.length, 1);
    assert.ok((await flagsDe(t.mensajeId)).includes('pausa_tras_modelo'));
    assert.ok(cw.estado.etiquetas.includes('pausa-agente'));
  });

  it('si ElevenLabs falla (HTTP 500), solo texto: el turno queda enviado y el consumo se devuelve', async () => {
    const { casos } = await montar({ entorno: CADA_1 });
    eleven.estado.modoTts = 'error';
    const t = deVoz({ texto: CONTENIDO });
    const r = await casos.procesar(t);
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
    assert.equal(eleven.estado.tts.length, 1);
    assert.equal((await consumo())?.['tts_caracteres'], 0);
    assert.ok(!(await flagsDe(t.mensajeId)).includes(PASO_VOZ_ENVIADA));
  });

  it('si ElevenLabs tarda más que el plazo, solo texto', async () => {
    const { casos } = await montar({ entorno: CADA_1 });
    eleven.estado.modoTts = 'lento';
    const r = await casos.procesar(deVoz({ texto: CONTENIDO }));
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
  });

  it('si Chatwoot rechaza la nota de voz, el turno sigue enviado (el texto ya salió) y queda la traza', async () => {
    const { casos } = await montar({ entorno: CADA_1 });
    cw.estado.fallarVoz = true;
    const t = deVoz({ texto: CONTENIDO });
    const r = await casos.procesar(t);
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
    assert.ok((await flagsDe(t.mensajeId)).includes('voz_fallida'));
  });

  it('un audio que no es OGG/Opus mono se convierte con ffmpeg (estéreo WAV → OGG/Opus mono)', { skip: !FFMPEG && 'sin ffmpeg en esta máquina' }, async () => {
    const { casos, voz } = await montar({ entorno: CADA_1 });
    voz.plazoTtsMs = 5_000;
    eleven.estado.modoTts = 'wav';
    await casos.procesar(deVoz({ texto: CONTENIDO }));
    const nota = visibles().find((m) => m.tipo === 'voz');
    assert.ok(nota, 'la nota de voz sale convertida');
    assert.ok(esOggOpusMono(nota.archivo!.bytes));
  });

  it('sin ffmpeg, un audio que no es OGG/Opus mono no sale (solo texto)', async () => {
    const { casos, voz } = await montar({ entorno: CADA_1 });
    voz.ffmpeg = '/no/existe/ffmpeg';
    eleven.estado.modoTts = 'estereo';
    const r = await casos.procesar(deVoz({ texto: CONTENIDO }));
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
  });

  it('tope diario de caracteres: alcanzado, solo texto y sin llamar a ElevenLabs', async () => {
    const { casos } = await montar({ entorno: { ...CADA_1, ELEVENLABS_TTS_CARACTERES_DIA: '60' } });
    await casos.procesar(deVoz({ texto: CONTENIDO }));
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
    assert.equal(eleven.estado.tts.length, 0);
  });

  it('tope diario: el segundo turno que no cabe va solo con texto (lo gastado se acumula por día)', async () => {
    const { casos } = await montar({ entorno: { ...CADA_1, ELEVENLABS_TTS_CARACTERES_DIA: '400' } });
    await casos.procesar(deVoz({ texto: CONTENIDO }));
    const gastado = (await consumo())?.['tts_caracteres'] ?? 0;
    assert.ok(gastado > 200 && gastado <= 400, `gastado ${gastado}`);
    await base.db.query('UPDATE conversaciones SET identificada = false');
    await casos.procesar(deVoz({ texto: CONTENIDO }));
    assert.equal(eleven.estado.tts.length, 1, 'la segunda no cabe en el tope');
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto', 'texto'], '(C-06): la 1.ª, audio y aviso; la 2.ª, texto');
  });

  it('con la voz apagada (o sin clave), nada cambia: solo texto y ninguna llamada', async () => {
    const { casos } = await montar({ entorno: { AGENTE_VOZ: 'apagado' } });
    await casos.procesar(trabajo({ texto: 'hola' }));
    await casos.procesar(notaDeVozEntrante());
    assert.equal(eleven.estado.tts.length + eleven.estado.stt.length, 0);
    assert.equal(cw.estado.descargas.length, 0);
    const sinClave = await montar({ entorno: { ELEVENLABS_API_KEY: '' } });
    assert.equal(sinClave.voz.activa, false);
  });
});

describe('notas de voz: solo si el cliente manda audio (D-A1, EVAL-REV, ; antes «de cada tres mensajes un audio»)', () => {
  /** Responde los mensajes en orden en la misma conversación (todos tienen que salir); devuelve sus ids. */
  async function responder(casos: CasosTurno, mensajes: readonly (string | Partial<TrabajoTurno>)[]): Promise<string[]> {
    const ids: string[] = [];
    for (const m of mensajes) {
      const t = trabajo(typeof m === 'string' ? { texto: m } : m);
      const r = await casos.procesar(t);
      assert.equal(r.estado, 'enviado', `mensaje ${t.mensajeId}: ${JSON.stringify(r)}`);
      ids.push(t.mensajeId);
    }
    return ids;
  }
  /** Qué respuestas (1.ª, 2.ª…) salieron con nota de voz, según la traza del turno. */
  async function conVoz(ids: readonly string[]): Promise<number[]> {
    const posiciones: number[] = [];
    for (const [i, id] of ids.entries()) if ((await flagsDe(id)).includes(PASO_VOZ_ENVIADA)) posiciones.push(i + 1);
    return posiciones;
  }
  const PREGUNTA = '¿dónde quedan?';
  /** Una nota de voz del cliente, ya transcrita (D-A1). */
  const audio = (texto: string): Partial<TrabajoTurno> => ({ texto, transcrito: true });

  it('si escribe, solo texto (también la 3.ª, que antes iba en audio); a su nota de voz, la respuesta en audio (1: solo el audio)', async () => {
    const { casos } = await montar();
    const escritas = await responder(casos, ['hola', 'hola', PREGUNTA, 'hola']);
    assert.deepEqual(await conVoz(escritas), [], 'D-A1: escribió, texto');
    assert.equal(eleven.estado.tts.length, 0, 'ni se llama a ElevenLabs');
    const [deVozId] = await responder(casos, [audio(OTRO_CONTENIDO)]);
    assert.deepEqual(await conVoz([deVozId!]), [1]);
    assert.ok((await flagsDe(deVozId!)).includes(FLAG_NOTA_DE_VOZ));
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto', 'texto', 'texto', 'texto', 'voz']);
    assert.equal(eleven.estado.tts.length, 1);
    sinDatosPersonales(eleven.estado.tts[0]?.cuerpo.text ?? '');
  });

  it('a una nota de voz con lo que nunca lleva voz (una petición sobre sus datos), solo texto', async () => {
    const { casos } = await montar();
    const [id] = await responder(casos, [audio('no quiero recibir publicidad')]);
    assert.ok((await flagsDe(id!)).includes('solicitud_datos'));
    assert.deepEqual(await conVoz([id!]), []);
    assert.equal(eleven.estado.tts.length, 0);
  });

  it('AGENTE_VOZ_CADA sigue siendo el tope de la voz sintética: con N=3, dos notas de voz seguidas → la 2.ª en texto; con N=1, las dos en audio', async () => {
    const tres = await montar();
    assert.deepEqual(await conVoz(await responder(tres.casos, [audio(PREGUNTA), audio(OTRO_CONTENIDO)])), [1]);
    const uno = await montar({ entorno: CADA_1 });
    assert.deepEqual(await conVoz(await responder(uno.casos, [audio(PREGUNTA), audio(OTRO_CONTENIDO)])), [1, 2]);
  });

  it('N configurable (AGENTE_VOZ_CADA=2: nota de voz, texto, nota de voz → las dos en audio; con N=3, solo la 1.ª) y validado: un entero de 1 a 10, también con la voz apagada', async () => {
    const { casos, voz } = await montar({ entorno: { AGENTE_VOZ_CADA: '2' } });
    assert.equal(voz.cada, 2);
    assert.deepEqual(await conVoz(await responder(casos, [audio(PREGUNTA), 'hola', audio(OTRO_CONTENIDO)])), [1, 3]);
    const tres = await montar();
    assert.deepEqual(await conVoz(await responder(tres.casos, [audio(PREGUNTA), 'hola', audio(OTRO_CONTENIDO)])), [1]);
    assert.equal(cadaRespuestasDeVoz(undefined), 3);
    assert.equal(cadaRespuestasDeVoz('  '), 3);
    assert.equal(cadaRespuestasDeVoz(' 10 '), 10);
    assert.equal(cadaRespuestasDeVoz('1'), 1);
    assert.equal(configuracionVoz({}).cadaRespuestas, 3, 'sin AGENTE_VOZ_CADA, N=3');
    for (const malo of ['0', '11', '2.5', '3.0', 'tres', '-1', '1e1', '0x3', '+3', '100']) {
      assert.throws(() => configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', AGENTE_VOZ_CADA: malo }), /AGENTE_VOZ_CADA debe ser un entero de 1 a 10/, malo);
    }
    assert.throws(() => configuracionVoz({ AGENTE_VOZ: 'apagado', AGENTE_VOZ_CADA: '0' }), /AGENTE_VOZ_CADA/);
    // La variable vieja ya no se lee: ni cuenta ni hace fallar el arranque.
    assert.equal(configuracionVoz({ AGENTE_VOZ_UMBRAL_CARACTERES: 'x' }).umbralObsoleto, true);
  });

  it('ElevenLabs caído: solo texto y el turno queda enviado; la siguiente nota de voz sí lleva audio', async () => {
    const { casos } = await montar();
    eleven.estado.modoTts = 'error';
    const [primera] = await responder(casos, [audio(PREGUNTA)]);
    assert.equal(eleven.estado.tts.length, 1, 'se pidió y falló');
    assert.equal((await consumo())?.['tts_caracteres'], 0, 'lo apartado se devuelve');
    eleven.estado.modoTts = 'ok';
    const [segunda] = await responder(casos, [audio(OTRO_CONTENIDO)]);
    assert.deepEqual(await conVoz([primera!, segunda!]), [2]);
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto', 'voz'], 'la 1.ª en texto, la 2.ª solo en audio');
    assert.equal(eleven.estado.tts.length, 2);
  });

  describe(' («afirmar», como en producción): las respuestas por código también', () => {
    let cerebro: CerebroAgente;
    before(async () => {
      cerebro = new CerebroAgente(base.db as unknown as BaseDatos, { cerebro: 'encendido' } as Configuracion);
      cerebro.carpeta = join(__dirname, '..', 'conocimiento', 'cerebro');
      await cerebro.onApplicationBootstrap();
      assert.ok(cerebro.disponible(), 'el cerebro real carga');
    });

  });
});

describe('notas de voz: audio del cliente (STT)', () => {

  it('la transcripción pasa por la puerta como cualquier texto: riesgo vital en una nota de voz pasa a personas', async () => {
    const { casos } = await montar({ identificada: true, entorno: { ...CADA_1, ...STT } });
    eleven.estado.transcripcion = 'ya no quiero vivir, me quiero quitar la vida';
    const r = await casos.procesar(notaDeVozEntrante());
    assert.equal(r.estado, 'escalado');
    assert.equal(r.motivo, 'riesgo_vital');
    assert.ok(cw.estado.etiquetas.includes('riesgo-vital'));
    assert.equal(eleven.estado.tts.length, 0, 'con riesgo vital, nunca audio');
  });

  it('auditoría 5: el reintento de un turno de audio ya decidido no vuelve a bajar ni a transcribir (ni tras un reinicio)', async () => {
    const m = await montar({ identificada: true, entorno: STT });
    const t = notaDeVozEntrante({ mensajeId: '851' });
    assert.equal((await m.casos.procesar(t)).estado, 'enviado');
    assert.equal(eleven.estado.stt.length, 1);
    const descargas = cw.estado.descargas.length;
    // Se cortó tras decidir: el turno quedó `decidido` con su respuesta. Otro proceso (sin memoria) lo retoma.
    await base.db.query(`UPDATE turnos SET estado = 'decidido', respuesta_pendiente = 'Respuesta ya decidida.' WHERE chatwoot_mensaje_id = 851`);
    const otro = m.instancia();
    assert.equal((await otro.casos.procesar(t)).estado, 'enviado');
    assert.equal(eleven.estado.stt.length, 1, 'sin segunda STT');
    assert.equal(cw.estado.descargas.length, descargas, 'sin segunda descarga');
    assert.equal(visibles().at(-1)?.contenido, 'Respuesta ya decidida.');
    // Y una reentrega del mismo mensaje ya enviado, tampoco.
    assert.equal((await m.instancia().casos.procesar(t)).estado, 'repetido');
    assert.equal(eleven.estado.stt.length, 1);
    assert.equal(cw.estado.descargas.length, descargas);
  });

  it('auditoría 4: si la descarga vence el plazo o se corta la red, no se reintenta', async () => {
    const m = await montar({ identificada: true, entorno: STT });
    let llamadas = 0;
    const casos = m.casos as unknown as { chatwoot: { descargarAdjunto: () => Promise<never> } };
    casos.chatwoot.descargarAdjunto = async () => {
      llamadas += 1;
      throw new ErrorDependencia('chatwoot', 'sin respuesta al descargar el adjunto: TimeoutError');
    };
    await m.casos.procesar(notaDeVozEntrante());
    assert.equal(llamadas, 1);
    assert.deepEqual(visibles().map((x) => x.contenido), [AVISO_ADJUNTO]);
  });

  it('si STT falla, el audio se trata como un adjunto sin texto (AGN el agradecimiento y el paso a contact center)', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT });
    eleven.estado.modoStt = 'error';
    const t = notaDeVozEntrante();
    const r = await casos.procesar(t);
    assert.deepEqual(r, { estado: 'escalado', motivo: 'adjunto_archivo' });
    assert.deepEqual(visibles().map((m) => m.contenido), [AVISO_ADJUNTO]);
    assert.ok((await flagsDe(t.mensajeId)).includes('adjunto_sin_texto'));
    assert.equal((await consumo())?.['stt_segundos'], 0, 'lo apartado se devuelve');
  });

  it('si STT tarda más que el plazo, también como hoy', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT });
    eleven.estado.modoStt = 'lento';
    await casos.procesar(notaDeVozEntrante());
    assert.deepEqual(visibles().map((m) => m.contenido), [AVISO_ADJUNTO]);
  });

  it('si el archivo nunca llega a Chatwoot (404 en todos los reintentos), como hoy y sin llamar a STT', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT });
    cw.estado.noGuardadoAun = 10;
    await casos.procesar(notaDeVozEntrante());
    assert.equal(cw.estado.descargas.length, 3, 'un intento y dos reintentos');
    assert.equal(eleven.estado.stt.length, 0);
    assert.deepEqual(visibles().map((m) => m.contenido), [AVISO_ADJUNTO]);
  });

  it('tope diario de minutos de STT: alcanzado, el audio se trata como hoy sin llamar a ElevenLabs', async () => {
    const { casos } = await montar({ identificada: true, entorno: { ...STT, ELEVENLABS_STT_MINUTOS_DIA: '1' } });
    cw.estado.audio = oggOpus(90);
    await casos.procesar(notaDeVozEntrante());
    assert.equal(eleven.estado.stt.length, 0);
    assert.deepEqual(visibles().map((m) => m.contenido), [AVISO_ADJUNTO]);
  });

  it('un turno que espera al anterior no vuelve a pagar la transcripción (se recuerda 10 min en memoria)', async () => {
    const { voz } = await montar({ entorno: STT });
    let bajadas = 0;
    const obtener = async () => {
      bajadas += 1;
      return { datos: oggOpus(2), tipo: 'audio/ogg' };
    };
    assert.equal(await voz.transcripcionDe('777', obtener), '¿Dónde queda el negocio?');
    assert.equal(await voz.transcripcionDe('777', obtener), '¿Dónde queda el negocio?');
    assert.equal(bajadas, 1);
    assert.equal(eleven.estado.stt.length, 1);
  });

  it('en una conversación que atiende una persona no se transcribe', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT });
    await casos.procesar(notaDeVozEntrante({ estadoChatwoot: 'open' }));
    assert.equal(eleven.estado.stt.length, 0);
    assert.equal(cw.estado.descargas.length, 0);
  });
});

describe('E26 · : la transcripción tiene su propio interruptor (AGENTE_VOZ_TRANSCRIPCION, apagado por defecto)', () => {
  const PREGUNTA = '¿dónde quedan?';

  /** Una nota de voz del cliente: lo que ve ella, lo que ve el equipo y lo que queda del turno. */
  async function notaDeVozSinTexto(entorno: Record<string, string>, identificada: boolean) {
    const { casos, voz } = await montar({ identificada, entorno });
    const t = notaDeVozEntrante();
    const resultado = await casos.procesar(t);
    const fila = (await base.db.query(`SELECT estado, motivo, flags FROM turnos WHERE chatwoot_mensaje_id = ${Number(t.mensajeId)}`)).rows[0] as { estado: string; motivo: string | null; flags: string[] };
    const observado = {
      resultado,
      fila,
      mensajes: cw.estado.mensajes.map((m) => [m.tipo, m.contenido ?? null]),
      etiquetas: [...cw.estado.etiquetas],
      descargas: cw.estado.descargas.length,
      stt: eleven.estado.stt.length,
      tts: eleven.estado.tts.length,
      consumo: await consumo(),
    };
    return { voz, observado };
  }

  it('por defecto, con la voz (TTS) encendida, la nota de voz del cliente ni se baja ni va a STT: adjunto sin texto, igual que con la voz apagada', async () => {
    for (const identificada of [true, false]) {
      const sinStt = await notaDeVozSinTexto({}, identificada);
      assert.deepEqual([sinStt.voz.activa, sinStt.voz.escucha], [true, false], 'TTS encendida, STT apagada');
      const o = sinStt.observado;
      assert.equal(o.descargas, 0, 'el audio no se baja de Chatwoot');
      assert.equal(o.stt, 0, 'nada va a ElevenLabs STT');
      assert.equal(o.tts, 0, 'el aviso de adjunto nunca lleva voz');
      assert.equal(o.consumo, null, 'nada apartado del tope de STT');
      // AGN el agradecimiento y el paso a contact center.
      assert.equal(o.resultado.estado, 'escalado');
      assert.equal(o.fila.motivo, 'adjunto_archivo');
      assert.ok(o.fila.flags.includes('adjunto_sin_texto') && o.fila.flags.includes('adjunto_audio'), o.fila.flags.join(','));
      assert.ok(!o.fila.flags.includes(FLAG_NOTA_DE_VOZ), 'no es una nota de voz transcrita');
      assert.ok(o.mensajes.some(([tipo, contenido]) => tipo === 'texto' && (contenido ?? '').includes(AVISO_ADJUNTO)), 'el cliente recibe el aviso de adjunto');
      const apagada = await notaDeVozSinTexto({ AGENTE_VOZ: 'apagado' }, identificada);
      assert.equal(apagada.voz.activa, false);
      assert.deepEqual(o, apagada.observado, `lo mismo que con la voz apagada (identificada=${identificada})`);
    }
  });

  it('sin STT, transcripcionDe devuelve null ANTES de obtener (no baja el audio) y transcribir no llama a ElevenLabs', async () => {
    const { voz } = await montar();
    let bajadas = 0;
    const obtener = async () => {
      bajadas += 1;
      return { datos: oggOpus(2), tipo: 'audio/ogg' };
    };
    assert.equal(await voz.transcripcionDe('778', obtener), null);
    assert.equal(bajadas, 0, 'la comprobación va antes de obtener()');
    assert.equal(await voz.transcribir(oggOpus(2), 'audio/ogg'), null);
    assert.equal(eleven.estado.stt.length, 0, 'ninguna petición a ElevenLabs STT');
    assert.equal(await consumo(), null, 'nada apartado del tope de STT');
  });

  it('AGENTE_VOZ_TRANSCRIPCION: vacía o «apagado» → sin STT; «encendido» → STT; otro valor hace fallar el arranque, también con la voz apagada', () => {
    const conVoz = { AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v' };
    assert.equal(configuracionVoz(conVoz).transcripcion, false, 'por defecto, apagada');
    assert.equal(configuracionVoz({}).transcripcion, false);
    for (const v of [undefined, '', '  ', 'apagado', 'APAGADO', ' apagado ']) assert.equal(transcripcionDeVoz(v), false, String(v));
    for (const v of ['encendido', 'ENCENDIDO', ' encendido ']) assert.equal(transcripcionDeVoz(v), true, v);
    assert.equal(configuracionVoz({ ...conVoz, ...STT }).transcripcion, true);
    for (const malo of ['si', 'sí', 'on', 'true', '1', 'produccion', 'encendida', 'apagada', 'off']) {
      assert.throws(() => configuracionVoz({ ...conVoz, AGENTE_VOZ_TRANSCRIPCION: malo }), /AGENTE_VOZ_TRANSCRIPCION debe ser «apagado», «encendido» o «panel», no «/, malo);
    }
    assert.throws(() => configuracionVoz({ AGENTE_VOZ: 'apagado', AGENTE_VOZ_TRANSCRIPCION: 'on' }), /AGENTE_VOZ_TRANSCRIPCION/, 'también con la voz apagada');
    assert.throws(() => configuracionVoz({ AGENTE_VOZ_TRANSCRIPCION: 'x'.repeat(500) }), (e: Error) => /«x{20}»\.$/.test(e.message), 'el valor sale recortado');
  });

  it('D-A1: con la STT apagada no hay voz: lo escrito va en texto y la nota de voz sin transcribir pasa a contact center con su aviso', async () => {
    const { casos, voz } = await montar();
    assert.deepEqual([voz.activa, voz.escucha, voz.cada], [true, false, 3]);
    let preguntas = 0;
    const transcripcionDe = voz.transcripcionDe.bind(voz);
    voz.transcripcionDe = async (id, obtener) => {
      preguntas += 1;
      return transcripcionDe(id, obtener);
    };
    const ids: string[] = [];
    // AGN la nota de voz del cliente sin transcribir pasa a contact center, así que va la última.
    const turnos = [trabajo({ texto: 'hola' }), trabajo({ texto: 'hola' }), trabajo({ texto: PREGUNTA }), trabajo({ texto: 'hola' }), trabajo({ texto: 'hola' }), trabajo({ texto: OTRO_CONTENIDO }), notaDeVozEntrante()];
    for (const [i, t] of turnos.entries()) {
      assert.equal((await casos.procesar(t)).estado, i === turnos.length - 1 ? 'escalado' : 'enviado', t.mensajeId);
      ids.push(t.mensajeId);
    }
    for (const id of ids) assert.ok(!(await flagsDe(id)).includes(PASO_VOZ_ENVIADA), id);
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto', 'texto', 'texto', 'texto', 'texto', 'texto', 'texto'], 'D-A1: sin nota de voz transcrita, todo en texto');
    assert.equal(visibles().at(-1)?.contenido, AVISO_ADJUNTO);
    assert.equal(eleven.estado.tts.length, 0, 'ni se llama a la TTS');
    assert.equal(eleven.estado.stt.length, 0);
    assert.equal(cw.estado.descargas.length, 0);
    assert.equal(preguntas, 0, 'con la STT apagada, CasosTurno ni pregunta a la STT');
  });

  it('el log de arranque dice «STT apagada (AGENTE_VOZ_TRANSCRIPCION)» por defecto y «STT scribe_v2» con encendido', async () => {
    const lineas = async (entorno: Record<string, string>) => {
      const { voz } = await montar({ entorno });
      const dichas: string[] = [];
      (voz as unknown as { log: { log: (m: string) => void; warn: (m: string) => void } }).log = { log: (m) => dichas.push(m), warn: (m) => dichas.push(m) };
      voz.onModuleInit();
      return dichas;
    };
    const apagada = await lineas({});
    assert.equal(apagada.length, 1, apagada.join(' | '));
    assert.match(apagada[0] ?? '', /^Notas de voz encendidas \(una de cada 3 respuestas; TTS eleven_multilingual_v2, STT apagada \(AGENTE_VOZ_TRANSCRIPCION\), topes /);
    assert.doesNotMatch(apagada[0] ?? '', /scribe/);
    const encendida = await lineas(STT);
    assert.match(encendida[0] ?? '', /TTS eleven_multilingual_v2, STT scribe_v2, topes /);
  });
});

describe('notas de voz: descarga anti-SSRF de Chatwoot', () => {
  it('el host de data_url no se usa: va siempre al origen interno de Chatwoot', async () => {
    let visitas = 0;
    const ajeno = await servidorHttp(() => {
      visitas += 1;
      return { cuerpo: 'no' };
    });
    try {
      const url = `${ajeno.url}/rails/active_storage/disk/clave123/nota.ogg`;
      const r = await descargarDeChatwoot(cw.url, url, 1_000_000);
      assert.equal(visitas, 0);
      assert.equal(r.datos.subarray(0, 4).toString('latin1'), 'OggS');
    } finally {
      await ajeno.cerrar();
    }
  });

  it('solo rutas de Active Storage; una redirección fuera de ellas se rechaza; tope de bytes', async () => {
    await assert.rejects(descargarDeChatwoot(cw.url, 'https://chat.publico.example/api/v1/accounts/1/conversations', 1_000_000), /active_storage/);
    const raro = await servidorHttp((_m, ruta) =>
      ruta.startsWith('/rails/active_storage/blobs/') ? { estado: 302, cabeceras: { location: 'http://169.254.169.254/latest/meta-data' } } : { cuerpo: Buffer.alloc(5_000) },
    );
    try {
      await assert.rejects(descargarDeChatwoot(raro.url, '/rails/active_storage/blobs/redirect/x/nota.ogg', 1_000_000), /active_storage/);
      await assert.rejects(descargarDeChatwoot(raro.url, '/rails/active_storage/disk/x/nota.ogg', 1_000), /bytes/);
    } finally {
      await raro.cerrar();
    }
  });
});

describe('notas de voz: piezas puras', () => {
  it('textoParaVoz: sin nombre, teléfono, correo, aviso de datos, enlaces ni emojis; conserva lo público del negocio', () => {
    const t = textoParaVoz(
      `Hola, bienvenida a Negocio Ejemplo ✨ Será un gusto ayudarle.\n\nMarta, la asesoría cuesta $300.000. Te llamamos al 3001112233 o te escribimos a elena.r@correo.com.\n\n${AVISO_DATOS}`,
      ['Elena Rojas'],
    );
    assert.match(t, /bienvenida a Negocio Ejemplo/);
    assert.match(t, /^Hola, bienvenida/);
    // (M-10): precios como los diría una persona.
    assert.match(t, /La asesoría cuesta 300 mil pesos\./i);
    assert.doesNotMatch(t, /Rojas|3001112233|correo\.com|https?:|✨|\[/);
    assert.doesNotMatch(t, /\n\s*Elena,/);
  });

  it('OGG: cabecera OggS + OpusHead mono; duración por la última página', () => {
    assert.ok(esOggOpusMono(oggOpus(3, 1)));
    assert.ok(!esOggOpusMono(oggOpus(3, 2)), 'estéreo no es una nota de voz');
    assert.ok(!esOggOpusMono(wavEstereo()));
    assert.equal(duracionOggSegundos(oggOpus(12.5)), 12.5);
    assert.equal(segundosEstimados(oggOpus(12.5)), 13);
    assert.equal(segundosEstimados(Buffer.alloc(20_000)), 10, 'sin OGG, por lo alto (16 kbit/s)');
  });

  it('configuración: apagada por defecto; produccion sin clave o sin voz → apagada; valores raros fallan', () => {
    assert.equal(configuracionVoz({}).modo, 'apagado');
    assert.equal(configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_VOICE_ID: 'v' }).motivoApagado, 'falta ELEVENLABS_API_KEY');
    assert.equal(configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'k' }).motivoApagado, 'falta ELEVENLABS_VOICE_ID');
    const v = configuracionVoz({ AGENTE_VOZ: 'produccion', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v' });
    assert.deepEqual([v.modo, v.modeloTts, v.modeloStt, v.cadaRespuestas, v.umbralObsoleto, v.url], ['produccion', 'eleven_multilingual_v2', 'scribe_v2', 3, false, 'https://api.elevenlabs.io']);
    assert.throws(() => configuracionVoz({ AGENTE_VOZ: 'pruebas' }), /AGENTE_VOZ/);
    assert.throws(() => configuracionVoz({ ELEVENLABS_TTS_CARACTERES_DIA: '-1' }), /ELEVENLABS_TTS_CARACTERES_DIA/);
    assert.equal(aceptaIdioma('eleven_multilingual_v2'), false);
    assert.equal(aceptaIdioma('eleven_flash_v2_5'), true);
  });

  // antes esta prueba daba por bueno IGNORAR el rechazo de la nota de voz del agente («el texto ya
  // había salido», cierto). Desde C-06 la nota de voz va sola y, si WhatsApp la rechaza, la
  // cliente se queda sin respuesta: el rechazo es un envío rechazado marcado `notaDeVoz` (el turno le reenvía el texto).
  it('webhook: una nota de voz trae su URL al turno; un rechazo de WhatsApp de una nota de voz del agente es un envío rechazado', () => {
    const c = clasificar({
      event: 'message_created', id: 345, message_type: 'incoming', content: null,
      conversation: { id: 12, status: 'pending' }, sender: { id: 7, type: 'contact', name: 'Laura' },
      attachments: [{ id: 1, file_type: 'audio', content_type: 'audio/ogg', file_size: 4321, data_url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/x/audio.ogg?disposition=inline' }],
    });
    assert.equal(c.tipo, 'turno');
    if (c.tipo !== 'turno') return;
    assert.deepEqual(c.trabajo.adjunto, ['audio']);
    assert.deepEqual(c.trabajo.audio, { url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/x/audio.ogg?disposition=inline', tipo: 'audio/ogg', bytes: 4321 });
    const foto = clasificar({ event: 'message_created', id: 346, message_type: 'incoming', content: null, conversation: { id: 12 }, attachments: [{ file_type: 'image', data_url: 'https://x/rails/active_storage/y' }] });
    assert.ok(foto.tipo === 'turno' && foto.trabajo.audio === undefined, 'solo el audio se transcribe');
    const rechazo = clasificar({
      event: 'message_updated', id: 9001, message_type: 'outgoing', private: false, content: null,
      content_attributes: { external_error: '131053: Media upload error' }, attachments: [{ file_type: 'audio' }],
      conversation: { id: 12, status: 'pending' }, sender: { id: 1, type: 'agent_bot' },
    });
    assert.equal(rechazo.tipo, 'envio_rechazado');
    assert.ok(rechazo.tipo === 'envio_rechazado' && rechazo.trabajo.notaDeVoz === true && rechazo.trabajo.mensajeId === '9001');
    const rechazoTexto = clasificar({
      event: 'message_updated', id: 9002, message_type: 'outgoing', private: false, content: 'hola',
      content_attributes: { external_error: '131047' }, conversation: { id: 12, status: 'pending' }, sender: { id: 1, type: 'agent_bot' },
    });
    assert.equal(rechazoTexto.tipo, 'envio_rechazado', 'el rechazo de un texto sigue pasando a personas (H5)');
    assert.ok(rechazoTexto.tipo === 'envio_rechazado' && rechazoTexto.trabajo.notaDeVoz === undefined);
  });
});

describe('la voz no lee las viñetas de las listas', () => {
  it('quita «- », «• » y «1. » al principio de cada línea antes de mandar el texto a la voz', async () => {
    const { textoParaVoz } = await import('../src/voz/voz');
    const texto = textoParaVoz('Tenemos tres opciones:\n- Asesoría\n• Limpieza\n1. Plan premium', []);
    assert.doesNotMatch(texto, /(^|\n)\s*(-|•|1\.)\s/);
    assert.match(texto, /Asesoría/);
    assert.match(texto, /Plan premium/);
  });

  it('A11b: una lista del modelo en una sola línea llega a la voz sin «1.» ni «•» (la base pasa por formatearMensaje)', async () => {
    // una lista que explica (la voz solo sale con contenido).
    const lista = 'Claro. Tenemos estas opciones: 1. Limpieza facial profunda, que retira impurezas y deja la piel luminosa 2. Plan de cuidado para manchas y textura 3. Asesoría con el profesional, que revisa tu piel y define el plan. ¿Cuál te interesa?';
    const { casos } = await montar({ identificada: true, modelo: lista, entorno: CADA_1 });
    assert.equal((await casos.procesar(deVoz({ texto: 'qué opciones tienen' }))).estado, 'enviado');
    const texto = eleven.estado.tts[0]?.cuerpo.text ?? '';
    assert.match(texto, /Limpieza facial/);
    assert.doesNotMatch(texto, /(^|\s)\d\.\s|•/);
  });

  it('A11b: verificarSalida quita el énfasis _x_ y *x* sin tocar correos, URL, direcciones, «2*3» ni viñetas', async () => {
    const { verificarSalida } = await import('../src/llm/verificar-salida');
    assert.equal(verificarSalida('La asesoría es el _primer paso_ y la hace *el profesional*.', [], 0).texto, 'La asesoría es el primer paso y la hace el profesional.');
    for (const igual of ['Escríbenos a maria_lopez@ejemplo.test.', 'Mira https://www.instagram.com/negocio_ejemplo/ ya.', 'Estamos en Cl. 1 # 2-3.', 'La cuenta es 2*3 = 6.', '* Plan premium']) {
       assert.equal(verificarSalida(igual, [], 0, igual).texto, igual);
    }
  });
});

describe(' (medido en producción): la dirección del negocio en la nota de voz, como la escriba el modelo', () => {
  it('las variantes de la dirección del negocio se leen «Calle 1 número 2-3» y la frase no se pierde', () => {
    const produccion = textoParaVoz('Estamos ubicados en la Calle 1 # 2-3, en la ciudad del negocio 🏥 ¿Te ayudo a agendar tu asesoría?', ['Laura']);
    assert.match(produccion, /^Estamos ubicados en la Calle 1 número 2-3, en la ciudad del negocio/, produccion);
    for (const direccion of ['Cl. 1 # 2-3, la ciudad', 'Cl 1 #2-3', 'Cll 1 No. 2 - 3', 'calle 1 N° 2-3', 'Calle 1 Nº2-3', 'CALLE 1 número 2-3', 'Calle 1 No 2-3']) {
      const t = textoParaVoz(`Estamos en la ${direccion}. ¿Te ayudo a agendar tu asesoría?`, ['Laura']);
      assert.match(t, /^Estamos en la Calle 1 número 2-3/, `${direccion} → «${t}»`);
    }
  });

  it('otra dirección (u otro número, u otro barrio) sigue siendo personal: la frase se quita', () => {
    for (const otra of ['Calle 80 # 10-20', 'Calle 125 # 17-22', 'Calle 1 # 2-30', 'Carrera 1 # 2-3', 'Cl. 126 # 17-21', 'Calle 1 # 2-3 apto 302', 'Calle 1 # 2-3 sur', 'Cl. 1 # 2-3 torre 2']) {
      const t = textoParaVoz(`Te esperamos en la ${otra}. ¿Te ayudo a agendar tu asesoría?`, ['Laura']);
      assert.equal(t, '¿Te ayudo a agendar tu asesoría?', `${otra} → «${t}»`);
    }
    assert.equal(textoParaVoz('Vives en el barrio Cedritos. ¿Te ayudo a agendar tu asesoría?', ['Laura']), '¿Te ayudo a agendar tu asesoría?');
  });
});

// ═════════════ a: fallas de audio reportadas por el negocio, reproducidas y cerradas ═════════════
// Adaptadas de las reproducciones del diagnóstico: fallan y pasan con el arreglo.

const STT_1 = { AGENTE_VOZ_TRANSCRIPCION: 'encendido', AGENTE_VOZ_CADA: '1' } as const;
const filaDe = async (mensajeId: string) =>
  (await base.db.query(`SELECT estado, motivo, flags, respuesta_chatwoot_id, escalar FROM turnos WHERE chatwoot_mensaje_id = ${Number(mensajeId)}`)).rows[0] as
    | { estado: string; motivo: string | null; flags: string[]; respuesta_chatwoot_id: string | null; escalar: boolean }
    | undefined;
/** Lo que manda Chatwoot v4.17.1 cuando WhatsApp falla al entregar una nota de voz del bot (message_updated + external_error). */
const rechazoDeLaNotaDeVoz = (id: string | null | undefined) => ({
  event: 'message_updated',
  id: Number(id),
  message_type: 'outgoing',
  private: false,
  content: null,
  sender: { type: 'agent_bot' },
  attachments: [{ file_type: 'audio', data_url: 'https://chat.publico.example/rails/active_storage/blobs/redirect/x/nota-de-voz.ogg' }],
  content_attributes: { external_error: '131053: Media upload error' },
  conversation: { id: 12, status: 'pending' },
});
/** Una respuesta del modelo que explica la asesoría (lleva voz) y ofrece horarios con fecha (la voz no los dice). */
const CON_HORARIOS =
  'La asesoría con el profesional dura unos 30 minutos y cuesta $300.000, que se abonan al servicio. Tengo estos espacios para tu asesoría:\n\n- El martes 17 de noviembre a las 9:00 a. m.\n- El miércoles 18 de noviembre a las 3:00 p. m.\n\n¿Cuál prefieres?';
/** Explica la asesoría (lleva voz) y trae un correo: la voz quita esa frase, que no es una fecha ni una hora. */
const CON_CORREO =
  'La asesoría con el profesional dura unos 30 minutos y cuesta $300.000, que se abonan al servicio. Los detalles te llegan a laura.perez@correo-de-prueba.com cuando agendes.';

describe(' (F1) · lo que la nota de voz no dice ya no se pierde', () => {
  it(': a una nota de voz, la respuesta con horarios sale SOLO en texto, con los horarios (antes: solo un audio sin ellos)', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1, modelo: CON_HORARIOS });
    eleven.estado.transcripcion = '¿Cuánto cuesta la asesoría y cuándo me pueden atender?';
    const t = notaDeVozEntrante();
    const r = await casos.procesar(t);
    assert.equal(r.estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto'], 'ningún audio: lo esencial (los horarios) no se puede decir en voz');
    assert.match(visibles()[0]?.contenido ?? '', /martes 17 de noviembre a las 9:00 a\. m\./);
    assert.match(visibles()[0]?.contenido ?? '', /miércoles 18 de noviembre/);
    assert.equal(eleven.estado.tts.length, 0, 'ni se pide la voz a ElevenLabs');
    const flags = (await filaDe(t.mensajeId))?.flags ?? [];
    assert.ok(flags.includes(FLAG_DATOS_AGENDA), `la guarda datos_agenda queda en el turno: ${flags.join(',')}`);
    assert.ok(!flags.includes('solo_audio'));
  });

  it('a una nota de voz, si la voz quita otro dato (un correo), salen el audio Y, aparte, solo esa frase en texto (sin duplicar lo que el audio ya dice)', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1, modelo: CON_CORREO });
    eleven.estado.transcripcion = '¿Cuánto cuesta la asesoría?';
    const t = notaDeVozEntrante();
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto']);
    assert.match(visibles()[1]?.contenido ?? '', /laura\.perez@correo-de-prueba\.com/, 'el texto con el dato que la voz calla');
    assert.doesNotMatch(visibles()[1]?.contenido ?? '', /dura unos 30 minutos|se abonan/, 'lo que el audio ya dijo no se repite en texto');
    assert.doesNotMatch(eleven.estado.tts[0]?.cuerpo.text ?? '', /correo|@/);
    const flags = (await filaDe(t.mensajeId))?.flags ?? [];
    assert.ok(flags.includes(FLAG_VOZ_CON_TEXTO) && flags.includes('voz_enviada') && flags.includes('solo_audio'), flags.join(','));
  });

  it('control: si la voz lo dice todo (dónde quedan), sigue saliendo solo el audio (C-06)', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1 });
    const t = notaDeVozEntrante();
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz']);
    const flags = (await filaDe(t.mensajeId))?.flags ?? [];
    assert.ok(flags.includes('solo_audio') && !flags.includes(FLAG_VOZ_CON_TEXTO) && !flags.includes(FLAG_DATOS_AGENDA), flags.join(','));
  });

  it('con la voz apagada, la misma respuesta con horarios sale igual que antes (texto) y sin flags nuevos', async () => {
    const { casos } = await montar({ identificada: true, entorno: { AGENTE_VOZ: 'apagado' }, modelo: CON_HORARIOS });
    const t = trabajo({ texto: '¿Cuánto cuesta la asesoría y cuándo me pueden atender?' });
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
    const flags = (await filaDe(t.mensajeId))?.flags ?? [];
    assert.ok(!flags.includes(FLAG_DATOS_AGENDA) && !flags.includes(FLAG_VOZ_CON_TEXTO), flags.join(','));
  });

  it('la guarda de la Agenda: un turno con horarios ofrecidos, cupo apartado, cita confirmada o datos pedidos nunca lleva audio', () => {
    const base = { respuesta: CON_HORARIOS, escalar: false, motivo: null };
    for (const flag of ['agenda_ia:ofrecida=2026-11-17T09:00:00-05:00', 'agenda_ia:apartada', 'agenda_ia:confirmada', 'agenda_ia:pide_datos', 'agenda_completa', 'agenda_pregunta:perfil_ia:documento', FLAG_DATOS_AGENDA]) {
      assert.equal(audioPermitido({ motivo: null, flags: [flag] }), false, flag);
      assert.equal(razonDeVoz({ ...base, flags: ['nota_de_voz_transcrita', flag] }), null, flag);
    }
    assert.equal(audioPermitido({ motivo: null, flags: ['agenda_en_curso', 'ofrecio_agendar'] }), true, 'mencionar la agenda no es darla');
  });

  it('fueraDeLaVoz (pura): los horarios con fecha son esenciales; el correo no; la dirección y el horario de atención sí se dicen', () => {
    const nombres = ['Laura Pérez'];
    const horarios = fueraDeLaVoz(CON_HORARIOS, textoParaVoz(CON_HORARIOS, nombres), nombres);
    assert.equal(horarios.esencial, true);
    assert.equal(horarios.frases.length, 2);
    const correo = fueraDeLaVoz(CON_CORREO, textoParaVoz(CON_CORREO, nombres), nombres);
    assert.deepEqual([correo.esencial, correo.frases.length], [false, 1]);
    const ubicacion =
      'Laura, Estamos en la Calle 1 # 2-3, Ciudad. Atendemos de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 2:00 p. m. Domingos y festivos no atendemos.\n\n¿Te ayudo a agendar tu asesoría?';
    assert.deepEqual(fueraDeLaVoz(ubicacion, textoParaVoz(ubicacion, nombres), nombres), { frases: [], esencial: false }, 'nada fuera: el audio lo dice todo');
    assert.deepEqual(fueraDeLaVoz('¡Hola, Laura! 🌸 El plan avanzado reduce la grasa bajo el mentón.', '¡Hola! El plan avanzado reduce la grasa bajo el mentón.', nombres).frases, [], 'el nombre solo no cuenta');
  });
});

describe(' (F2) · WhatsApp rechaza la nota de voz del agente: se reenvía el texto', () => {
  it(': tras una respuesta solo en audio, el rechazo es un envío rechazado y el cliente recibe el texto (antes: se ignoraba)', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1 });
    const t = notaDeVozEntrante();
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    const fila = await filaDe(t.mensajeId);
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz'], 'solo salió el audio');
    assert.ok(fila?.flags.includes('solo_audio'));
    const c = clasificar(rechazoDeLaNotaDeVoz(fila?.respuesta_chatwoot_id));
    assert.equal(c.tipo, 'envio_rechazado');
    if (c.tipo !== 'envio_rechazado') return;
    assert.equal(c.trabajo.notaDeVoz, true);
    const r = await casos.envioRechazado(c.trabajo);
    assert.equal(r.estado, 'reenviado', r.motivo);
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto']);
    const reenviado = visibles()[1]?.contenido ?? '';
    assert.match(reenviado, /Cl\. 1 |Calle 1 /, `el texto de esa respuesta: ${reenviado}`);
    assert.doesNotMatch(reenviado, /\[[A-Z_]+\]/, 'sin marcadores');
    const despues = await filaDe(t.mensajeId);
    assert.equal(despues?.estado, 'enviado', 'no falla ni pasa a personas: el cliente ya tiene su respuesta');
    assert.ok(despues?.flags.includes(PASO_VOZ_RECHAZADA));
    assert.ok(Number(despues?.respuesta_chatwoot_id) > Number(fila?.respuesta_chatwoot_id), 'la respuesta del turno es ahora el texto (un rechazo de este sigue el camino de siempre)');
    assert.ok(cw.estado.mensajes.some((m) => m.tipo === 'nota' && /rechazó la nota de voz/.test(m.contenido ?? '')), 'la asesora lo ve en una nota');
    // Un aviso repetido de la misma nota de voz no reenvía otra vez.
    const repetido = clasificar(rechazoDeLaNotaDeVoz(fila?.respuesta_chatwoot_id));
    if (repetido.tipo === 'envio_rechazado') await casos.envioRechazado(repetido.trabajo).then(() => undefined, () => undefined);
    assert.equal(visibles().length, 2);
  });

  it('si el audio salió con solo la frase del dato en texto, el rechazo del audio reenvía la respuesta completa por escrito', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1, modelo: CON_CORREO });
    eleven.estado.transcripcion = '¿Cuánto cuesta la asesoría?';
    const t = notaDeVozEntrante();
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    const fila = await filaDe(t.mensajeId);
    const c = clasificar(rechazoDeLaNotaDeVoz(fila?.respuesta_chatwoot_id));
    assert.ok(c.tipo === 'envio_rechazado');
    if (c.tipo !== 'envio_rechazado') return;
    assert.equal((await casos.envioRechazado(c.trabajo)).estado, 'reenviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz', 'texto', 'texto'], 'la respuesta completa, porque el audio no le llegó');
    assert.match(visibles()[2]?.contenido ?? '', /dura unos 30 minutos/);
    assert.ok((await filaDe(t.mensajeId))?.flags.includes(PASO_VOZ_RECHAZADA));
  });

  it('si el texto no está (el historial ya conoce una respuesta posterior), el rechazo pasa a una persona como cualquier otro (H5)', async () => {
    const { casos, agente } = await montar({ identificada: true, entorno: STT_1 });
    const t = notaDeVozEntrante();
    assert.equal((await casos.procesar(t)).estado, 'enviado');
    const fila = await filaDe(t.mensajeId);
    await agente.recordar('12', '99999', [{ rol: 'assistant', texto: 'Otra respuesta posterior.' }], Number(fila?.respuesta_chatwoot_id) + 50);
    const c = clasificar(rechazoDeLaNotaDeVoz(fila?.respuesta_chatwoot_id));
    if (c.tipo !== 'envio_rechazado') return assert.fail(c.tipo);
    assert.equal((await casos.envioRechazado(c.trabajo)).estado, 'fallido');
    assert.ok(!visibles().some((m) => m.tipo === 'texto' && /Otra respuesta posterior/.test(m.contenido ?? '')), 'nunca reenvía otra respuesta');
    assert.equal((await filaDe(t.mensajeId))?.motivo, 'envio_rechazado');
  });

  it('textoParaReenviar (pura): sin el marcador del nombre (con su coma) ni frases con otro marcador', () => {
    assert.equal(textoParaReenviar('[NOMBRE], el plan avanzado reduce la grasa bajo el mentón.'), 'El plan avanzado reduce la grasa bajo el mentón.');
    assert.equal(textoParaReenviar('¡Hola, [NOMBRE]! El plan avanzado reduce la grasa.'), '¡Hola! El plan avanzado reduce la grasa.');
    assert.equal(textoParaReenviar('[nota de voz omitida]'), null);
    assert.equal(textoParaReenviar(null), null);
  });
});

describe(' (F4) · «no me carga el audio», «me lo puedes escribir»: el texto y nada más en audio', () => {
  it('reconoce cuando el audio no le sirve o pide que se lo escriban; no confunde lo demás', () => {
    for (const t of ['No se escucha el audio', 'no me carga el audio', 'No me llegó el audio', '¿Me lo puedes escribir?', 'No entendí el audio', 'Escríbeme', 'Escríbeme por favor', 'el audio no me abre', 'no pude abrir la nota de voz', 'me lo escribes porfa', 'no entendí nada del audio']) {
      const n = normalizar(t);
      assert.ok(audioNoLeSirve(n) && noPuedeEscuchar(n), t);
      assert.equal(preferenciaDeAudio(n), 'no', t);
      assert.equal(soloPreferenciaDeAudio(n), true, `«${t}» es solo eso: el acuse por código`);
    }
    assert.equal(soloPreferenciaDeAudio(normalizar('no me cargó el audio, ¿cuánto cuesta la asesoría?')), false, 'con otra pregunta, se responde la pregunta');
    for (const t of ['escríbeme el lunes', '¿me puedes escribir el precio?', 'no entiendo el precio', 'el precio no me llegó', 'no me sirve ese horario', 'hola']) {
      assert.equal(audioNoLeSirve(normalizar(t)), false, t);
    }
  });

  it(': tras una respuesta solo en audio, «no me carga el audio» → su texto reenviado y, después, nada más en audio', async () => {
    const { casos } = await montar({ identificada: true, entorno: STT_1 });
    const audio = notaDeVozEntrante();
    assert.equal((await casos.procesar(audio)).estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['voz']);
    const queja = trabajo({ texto: 'no me carga el audio' });
    assert.equal((await casos.procesar(queja)).estado, 'enviado');
    const textos = visibles().slice(1).map((m) => m.contenido ?? '');    assert.ok(textos.some((x) => /Cl\. 1 |Calle 1 /.test(x)), `reenvía en texto lo del audio: ${JSON.stringify(textos)}`);
    const flags = (await filaDe(queja.mensajeId))?.flags ?? [];
    assert.ok(flags.includes('voz:no') && flags.includes('voz:reenvio_texto'), flags.join(','));
    // La siguiente nota de voz se responde en texto: no se vuelve a responder en audio en esta conversación.
    eleven.estado.transcripcion = '¿Cuánto cuesta el plan premium?';
    const tts = eleven.estado.tts.length;
    const otra = notaDeVozEntrante();
    assert.equal((await casos.procesar(otra)).estado, 'enviado');
    assert.equal(visibles().at(-1)?.tipo, 'texto');
    assert.equal(eleven.estado.tts.length, tts, 'ninguna voz nueva');
  });
});

describe(' (F3) · ráfaga: una nota de voz cuya transcripción termina tarde ya no se pierde', () => {
  async function montarConRafaga() {
    const m = await montar({ identificada: true, entorno: STT_1 });
    (m.configuracion as unknown as { rafaga: unknown }).rafaga = { esperaMs: 8_000, topeMs: 90_000 };
    let reloj = Date.now();
    m.casos.ahoraMs = () => reloj;
    return { ...m, avanzar: (ms: number) => (reloj += ms), ahora: () => reloj };
  }

  it('control: audio + texto con la STT a tiempo → una sola respuesta que cubre las dos cosas', async () => {
    const m = await montarConRafaga();
    const t0 = m.ahora();
    m.voz.plazoSttMs = 60_000;
    const audio = notaDeVozEntrante({ mensajeId: '9101', creadoEn: new Date(t0).toISOString() });
    const texto = trabajo({ mensajeId: '9102', texto: '¿y abren los sábados?', creadoEn: new Date(t0 + 2_000).toISOString() });
    m.avanzar(1_000);
    await m.casos.procesar(audio).catch((e: unknown) => e);
    m.avanzar(2_000);
    await assert.rejects(m.casos.procesar(texto), EsperarRafaga);
    m.avanzar(10_000);
    assert.equal((await m.casos.procesar(texto)).estado, 'enviado');
    assert.deepEqual(visibles().map((m) => m.tipo), ['texto']);
    // lo último que mandó fue un texto: la respuesta va solo por escrito (la voz es para quien termina en audio).
    assert.ok(!(await filaDe('9102'))?.flags.includes('nota_de_voz_transcrita'));
    assert.equal((await filaDe('9101'))?.motivo, 'rafaga_agrupada');
  });

  it(': la STT tarda más que el plazo de la ráfaga → la ráfaga responde el texto y el audio se responde después en su propio turno (antes: omitido sin aviso)', async () => {
    const m = await montarConRafaga();
    const t0 = m.ahora();
    m.voz.plazoSttMs = 60_000;
    eleven.estado.modoStt = 'pausado';
    eleven.estado.transcripcion = '¿Cuánto cuesta el plan premium?';
    const audio = notaDeVozEntrante({ mensajeId: '9201', creadoEn: new Date(t0).toISOString() });
    const texto = trabajo({ mensajeId: '9202', texto: '¿y abren los sábados?', creadoEn: new Date(t0 + 2_000).toISOString() });
    m.avanzar(1_000);
    const pAudio = m.casos.procesar(audio).then((r) => r, (e: unknown) => e);
    await esperarHasta(() => retenidas.has('stt'));
    m.avanzar(2_000);
    await assert.rejects(m.casos.procesar(texto), EsperarRafaga);
    m.avanzar(35_000);
    assert.equal((await m.casos.procesar(texto)).estado, 'enviado', 'el texto se responde sin esperar más');
    assert.equal((await filaDe('9201')), undefined, 'el audio no se cierra como agrupado: esa respuesta no lo incluye');
    soltar('stt');
    const ra = await pAudio;
    assert.ok(!(ra instanceof Error), `el audio no queda esperando: ${String(ra)}`);
    assert.equal((ra as { estado: string }).estado, 'enviado', JSON.stringify(ra));
    const filaAudio = await filaDe('9201');
    assert.equal(filaAudio?.estado, 'enviado');
    assert.ok(filaAudio?.flags.includes('nota_de_voz_transcrita'), 'responde lo que dijo en el audio');
    assert.equal(visibles().length, 2, 'dos respuestas: la del texto y la del audio');
  });
});

