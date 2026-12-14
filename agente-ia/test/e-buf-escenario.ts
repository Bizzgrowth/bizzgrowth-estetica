/**
 * AGN el equipo, «que responda una sola vez como las asesoras,
 * deberías colocarle un buffer o algo». Un escenario fijo de ráfagas (varios mensajes seguidos de la misma
 * cliente) de punta a punta, como los de: CasosTurno con PGlite, el cerebro real, Chatwoot, CRM,
 * modelo y voz falsos, el webhook (la ráfaga apuntada en el Redis del agente antes de encolar) y un registro de
 * TODO lo que el agente le pide a Chatwoot, en orden, con lo que devuelve cada turno.
 *
 * Con `AGENTE_RAFAGA_ESPERA_S=0` (el defecto) el agente tiene que dar exactamente lo mismo que el de antes de
 * la referencia (`e-buf-referencia-espera-0.json`) se grabó con este mismo escenario sobre ``,
 * ANTES de tocar `src/` (`GRABAR_EBUF=1 npx tsx test/e-buf-escenario.ts`), mensaje a mensaje y en orden.
 * Las pruebas con espera (`rafaga-espera.test.ts`) usan además la cola simulada de abajo. No es un archivo de
 * pruebas. Todo sintético: ningún dato de una persona real.
 */
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import type { Anuncio } from '../src/turnos/anuncio';
import { cargarMapaAreas } from '../src/turnos/areas';
import { CasosTurno, type ResultadoTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import type { EstadoChatwoot } from '../src/turnos/relectura';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { relojNatural } from '../src/turnos/naturalidad';
import type { Voz } from '../src/voz/elevenlabs';
import type { LectorImagenes } from '../src/vision/lector-imagenes';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';

Logger.overrideLogger(false);

/** Una llamada del agente a Chatwoot (o a la voz: `tts`), tal cual (método, conversación y argumentos). */
export interface LlamadaChatwoot {
  metodo: string;
  conversacion: string;
  args: unknown[];
}

/** Un mensaje del cliente: conversación, texto, segundos desde el primero de su conversación y lo que trae el evento. */
export interface PasoEscenario {
  conversacion: string;
  texto: string;
  /** Segundos desde el primer mensaje de la conversación (la hora del mensaje en Chatwoot). */
  enS: number;
  /** Bandeja (por defecto la 3; la 99 es la de pruebas del modelo con la configuración `defecto`). */
  inboxId?: string;
  /** Solo un archivo, sin texto (H13). */
  adjunto?: string[];
  /** Solo en las pruebas con espera: estado en Chatwoot al llegar (por defecto `pending`) y la etiqueta `ia-apagada`. */
  estadoChatwoot?: string;
  iaApagada?: boolean;
  /** Solo en las pruebas con espera: una nota de voz (un adjunto de audio con su URL), sin texto. */
  audio?: boolean;
  /** Solo en las pruebas con espera: la persona asignada al llegar (`meta.assignee` del evento; `null`: nadie). */
  asignadoAlLlegar?: string | null;
  /** AGN INT-AG (parte 2): una foto sola (un adjunto de imagen con su URL), sin texto; `tipo` es el declarado. */
  foto?: { tipo?: string; bytes?: number };
  /** ANUNCIO: el anuncio de Meta que trae el evento (`content_attributes.referral`, ya leído por evento.ts). */
  anuncio?: Anuncio;
}

/** Conversaciones del escenario, ya identificadas y con la autorización aceptada (salvo la 9282, nueva). */
export const CONVERSACIONES = ['9281', '9282', '9283', '9284', '9285', '9286', '9287', '9288'] as const;
export const CONVERSACION_NUEVA = '9282';

/**
 * El escenario (encargo):
 *  · 9281 el caso real del encargo (cuatro mensajes; hoy, cuatro respuestas: dos despedidas y dos ofertas de agendar);
 *  · 9282 «Hola» / «quiero info de plan premium» / «cuánto vale», en una conversación nueva;
 *  · 9283 urgencia en el 2.º mensaje; 9288 riesgo vital en el 2.º;
 *  · 9284 «quiero hablar con una persona» en el 2.º;
 *  · 9285 una foto sin texto y después el texto;
 *  · 9286 lo que redacta el modelo (bandeja 99) en dos mensajes;
 *  · 9287 un solo mensaje.
 */
export const ESCENARIO: readonly PasoEscenario[] = [
  { conversacion: '9281', texto: 'No gracias', enS: 0 },
  { conversacion: '9281', texto: 'No le puedo decir a la persona que vaya y la valoren', enS: 6 },
  { conversacion: '9281', texto: 'Para saber el precio', enS: 12 },
  { conversacion: '9281', texto: 'Gracias buscaré otra opción', enS: 18 },
  { conversacion: '9282', texto: 'Hola', enS: 0 },
  { conversacion: '9282', texto: 'quiero info de plan premium', enS: 5 },
  { conversacion: '9282', texto: 'cuánto vale', enS: 10 },
  { conversacion: '9283', texto: 'hola buenas', enS: 0 },
  { conversacion: '9283', texto: 'me hice el servicio y no puedo respirar', enS: 8 },
  { conversacion: '9284', texto: 'buenas tardes', enS: 0 },
  { conversacion: '9284', texto: 'quiero hablar con una persona', enS: 7 },
  { conversacion: '9285', texto: '', enS: 0, adjunto: ['image'] },
  { conversacion: '9285', texto: 'es para saber si me pueden quitar esta mancha', enS: 9 },
  { conversacion: '9286', texto: 'me interesa el plan premium', enS: 0, inboxId: '99' },
  { conversacion: '9286', texto: 'cuánto dura el efecto?', enS: 10, inboxId: '99' },
  { conversacion: '9287', texto: 'hola, quiero información de servicio mensual', enS: 0 },
  { conversacion: '9288', texto: 'hola', enS: 0 },
  { conversacion: '9288', texto: 'me quiero morir', enS: 6 },
];

/** Lo que devuelve una corrida: el resultado de cada turno y las llamadas a Chatwoot en orden. */
export interface Corrida {
  resultados: ResultadoTurno[];
  llamadas: LlamadaChatwoot[];
}

/** Las dos configuraciones del escenario (lo que difiere de una configuración vacía), como en. */
export type NombreConfiguracion = 'produccion' | 'defecto';

const BASE_CONFIGURACION = {
  crm: { panelUrl: null },
  chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [] },
};

/** Los interruptores de /opt/agente-ia/.env de producción (los), ya leídos. */
const PRODUCCION = {
  ...BASE_CONFIGURACION,
  llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
  porConfirmar: 'afirmar',
  pidePersona: 'ofrecer',
  equipoPorArea: { modo: 'anotar', equipos: {} },
};

/** Sin interruptores: el modelo solo en la bandeja de pruebas 99 (para cubrir su camino), lo demás por defecto. */
const DEFECTO = {
  ...BASE_CONFIGURACION,
  llm: { modo: 'pruebas', inboxesPrueba: ['99'], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
  porConfirmar: 'neutra',
  pidePersona: 'pasar',
};

export const CONFIGURACIONES: Record<NombreConfiguracion, Record<string, unknown>> = { produccion: PRODUCCION, defecto: DEFECTO };

/** Hora del primer mensaje de la primera conversación; cada conversación empieza 10 minutos después de la anterior. */
export const INICIO_MS = Date.parse('2026-10-26T15:00:00Z');
export const ENTRE_CONVERSACIONES_MS = 10 * 60_000;

/** La hora (ms) de un paso: la de su conversación más sus segundos. */
export function horaDelPaso(p: Pick<PasoEscenario, 'conversacion' | 'enS'>): number {
  const indice = (CONVERSACIONES as readonly string[]).indexOf(p.conversacion);
  return INICIO_MS + Math.max(0, indice) * ENTRE_CONVERSACIONES_MS + p.enS * 1000;
}

const PERSONA = '00000000-0000-0000-0000-00000000ebaa';
/** Un servicio con descripción pública (sintética) para que el motor pueda hablar del plan premium. */
export const DESCRIPCION_PLAN_PREMIUM = 'El plan premium relaja los músculos de la expresión para suavizar las líneas del rostro.';
function contexto(): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: PERSONA, nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: DESCRIPCION_PLAN_PREMIUM, precioReferenciaCop: 1_000_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const CARPETA_CEREBRO = join(__dirname, '..', 'conocimiento', 'cerebro');
const ARCHIVO_AREAS = join(__dirname, '..', 'conocimiento', 'areas-equipos.json');

/** Opciones del montaje: lo que se mezcla en la configuración, el modelo y la relectura de Chatwoot. */
export interface OpcionesMontaje {
  extra?: Record<string, unknown>;
  /** Lo que responde el modelo (por defecto, un texto fijo) y lo que recibe (para mirarlo). */
  modelo?: (mensajes: MensajeModelo[]) => string;
  /** la respuesta completa del modelo (con herramientas); manda sobre `modelo`. */
  modeloCompleto?: (mensajes: MensajeModelo[]) => RespuestaModelo;
  /** Lo que devuelve la relectura de Chatwoot (`conversations#show`); por defecto, del bot. */
  releer?: (conversacion: string) => EstadoChatwoot;
  /** Solo en las pruebas con espera: la voz (p. ej. con la STT encendida) en lugar de la de la configuración. */
  voz?: Voz;
  /** Solo en las pruebas con espera: Chatwoot deja bajar los adjuntos (notas de voz). */
  descargarAdjunto?: PuertoChatwoot['descargarAdjunto'];
  /** Solo en las pruebas con espera: el CRM falla (lanza) en la llamada `contexto` número n (1 la primera). */
  crmFallaEnContexto?: number[];
  /** Solo en las pruebas con espera: la ráfaga del Redis volátil (para mirarla, apagarla o hacerla fallar). */
  memoriaRafaga?: MemoriaRafaga;
  /** AGN INT-AG (parte 2): la lectura de fotos (LectorImagenes de verdad contra un doble del gateway). */
  vision?: LectorImagenes;
  /** AGN (A-INTAG H2): el corte del CRM (por defecto, ninguno) o que consultarlo falle. */
  pausa?: ContextoAgente['pausa'];
  pausaFalla?: boolean;
  /** AGN (punto 6): lo que devuelve la lectura del historial de Chatwoot (H2; por defecto, nada). */
  leerMensajes?: PuertoChatwoot['leerMensajes'];
  /** lo que se añade al CRM doble (p. ej. el calendario de la IA,.3). */
  crmExtra?: Partial<PuertoCrm>;
  /** Chatwoot no responde al escribir los atributos (la llamada queda anotada y lanza). */
  atributosFalla?: boolean;
  /** ANUNCIO: la lectura del anuncio de origen en el historial de Chatwoot (por defecto, el puerto no la tiene). */
  anuncioDelHistorial?: PuertoChatwoot['anuncioDelHistorial'];
  /** Chatwoot deja quitar una etiqueta (`ia-agendando`); por defecto el puerto no lo tiene. */
  quitarEtiqueta?: boolean;
  /** el id de Chatwoot de lo que envía el agente (texto o, con `null`, una nota de voz); por defecto, 90 001, 90 002… */
  alEnviar?: (conversacion: string, texto: string | null) => string;
}

/** Todo lo que una corrida necesita, montado sobre una base nueva. `cerrar` al terminar. */
export interface Montaje {
  casos: CasosTurno;
  rafaga: MemoriaRafaga;
  /** El Redis en memoria de la ráfaga (para ver qué guarda), si no se pasó otra. */
  redisRafaga: ReturnType<typeof redisRafagaEnMemoria>;
  llamadas: LlamadaChatwoot[];
  /** La hora (`reloj()`) de cada llamada de `llamadas`, en el mismo orden (fuera de la referencia). */
  momentos: number[];
  /** El reloj con que se anotan los momentos (por defecto, Date.now). */
  reloj: { ahora: () => number };
  /** Lo que recibió el modelo en cada petición. */
  peticiones: MensajeModelo[][];
  /** Para anotar en `llamadas` desde la prueba (p. ej. la hora simulada). */
  anotar: (metodo: string, conversacion: string, ...args: unknown[]) => void;
  /** El trabajo que encola el webhook para un paso, con su id de Chatwoot. */
  trabajo: (p: PasoEscenario, mensajeId: string) => TrabajoTurno;
  cerrar: () => Promise<void>;
  db: BaseDatos;
}

/** Monta el agente con la configuración `nombre`. En `produccion`, la voz es un doble (una de cada 3 respuestas). */
export async function montar(nombre: NombreConfiguracion, opciones: OpcionesMontaje = {}): Promise<Montaje> {
  // INT-AG: el saludo lleva la franja de la ciudad del negocio (naturalidad.ts): con el reloj del escenario (10:00 a 11:30 en
  // la ciudad, siempre la mañana), como t21 y t26; si no, la referencia dependería de la hora en que se corre.
  const relojAntes = relojNatural.ahora;
  relojNatural.ahora = () => new Date(INICIO_MS);
  // la agenda (C-10, C-11 y el calendario de la IA) con el mismo reloj del escenario.
  const relojAgendaAntes = relojAgenda.ahora;
  relojAgenda.ahora = () => new Date(INICIO_MS);
  const base = await basePGlite();
  const db = base.db as unknown as BaseDatos;
  const cerebro = new CerebroAgente(db, { cerebro: 'encendido' } as Configuracion);
  cerebro.carpeta = CARPETA_CEREBRO;
  await cerebro.onApplicationBootstrap();
  if (!cerebro.disponible()) throw new Error('el cerebro no cargó');
  for (const c of CONVERSACIONES) {
    const nueva = c === CONVERSACION_NUEVA;
    await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, $2, $3)`, [
      c,
      nueva ? 'pendiente' : 'aceptado',
      !nueva,
    ]);
  }
  const llamadas: LlamadaChatwoot[] = [];
  const momentos: number[] = [];
  const reloj = { ahora: () => Date.now() };
  const anotar = (metodo: string, conversacion: string, ...args: unknown[]) => {
    llamadas.push({ metodo, conversacion, args: JSON.parse(JSON.stringify(args)) as unknown[] });
    momentos.push(reloj.ahora());
  };
  let n = 90_000;
  const peticiones: MensajeModelo[][] = [];
  const configuracion = { ...CONFIGURACIONES[nombre], ...(opciones.extra ?? {}) } as unknown as Configuracion;
  const puerto: PuertoModelo = {
    async completar(m: MensajeModelo[]): Promise<RespuestaModelo> {
      peticiones.push(JSON.parse(JSON.stringify(m)) as MensajeModelo[]);
      if (opciones.modeloCompleto) return opciones.modeloCompleto(m);
      const texto = opciones.modelo ? opciones.modelo(m) : 'Con gusto te cuento. ¿Te ayudo a agendar tu asesoría?';
      return { mensaje: { role: 'assistant', content: texto }, tokensEntrada: 10, tokensSalida: 5 };
    },
  };
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, puerto, cerebro);
  const chatwoot: PuertoChatwoot = {
    async enviar(conversacion, texto) {
      anotar('enviar', conversacion, texto);
      return opciones.alEnviar ? opciones.alEnviar(conversacion, texto) : String((n += 1));
    },
    async nota(conversacion, texto) {
      anotar('nota', conversacion, texto);
    },
    async abrir(conversacion) {
      anotar('abrir', conversacion);
    },
    async asignarEquipo(conversacion, equipo) {
      anotar('asignarEquipo', conversacion, equipo);
    },
    async sumarEtiquetas(conversacion, etiquetas) {
      anotar('sumarEtiquetas', conversacion, etiquetas);
    },
    async atributos(conversacion, valores) {
      anotar('atributos', conversacion, valores);
      if (opciones.atributosFalla) throw new Error('chatwoot: sin respuesta de /custom_attributes (doble)');
    },
    async conversacion(conversacion) {
      anotar('conversacion', conversacion);
      return opciones.releer ? opciones.releer(conversacion) : CHATWOOT_DEL_BOT.conversacion();
    },
    async leerMensajes(conversacion, o) {
      anotar('leerMensajes', conversacion);
      return opciones.leerMensajes ? opciones.leerMensajes(conversacion, o) : CHATWOOT_DEL_BOT.leerMensajes();
    },
    async enviarNotaDeVoz(conversacion, audio) {
      anotar('enviarNotaDeVoz', conversacion, audio.length);
      return opciones.alEnviar ? opciones.alEnviar(conversacion, null) : String((n += 1));
    },
    ...(opciones.descargarAdjunto ? { descargarAdjunto: opciones.descargarAdjunto } : {}),
    ...(opciones.quitarEtiqueta
      ? {
          quitarEtiqueta: async (conversacion: string, etiqueta: string) => {
            anotar('quitarEtiqueta', conversacion, etiqueta);
          },
        }
      : {}),
    ...(opciones.anuncioDelHistorial
      ? {
          anuncioDelHistorial: async (conversacion: string, plazoMs: number) => {
            anotar('anuncioDelHistorial', conversacion);
            return opciones.anuncioDelHistorial!(conversacion, plazoMs);
          },
        }
      : {}),
  };
  let llamadasContexto = 0;
  const crm: PuertoCrm = {
    contexto: async () => {
      llamadasContexto += 1;
      if (opciones.crmFallaEnContexto?.includes(llamadasContexto)) throw new Error('CRM: sin respuesta (doble)');
      return { ...contexto(), ...(opciones.pausa ? { pausa: opciones.pausa } : {}) };
    },
    pausa: async () => {
      if (opciones.pausaFalla) throw new Error('CRM: sin respuesta (doble)');
      return opciones.pausa ?? contexto().pausa;
    },
    registrarConsentimiento: async (p) => {
      anotar('crm.registrarConsentimiento', p.chatwootConversacionId, p.estado);
    },
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
    ...(opciones.crmExtra ?? {}),
  };
  // La voz de producción: encendida, una de cada 3, sin STT. Sin ElevenLabs: unos bytes fijos.
  const voz = opciones.voz ??
    (nombre === 'produccion'
      ? ({
          activa: true,
          habla: true, // : la voz encendida y el interruptor «Responder con notas de voz» del CRM prendido
          escucha: false,
          cada: 3,
          async sintetizar(texto: string) {
            anotar('tts', '', texto);
            return Buffer.from('OggS-doble');
          },
          async transcripcionDe() {
            return null;
          },
        } as unknown as Voz)
      : undefined);
  const redisRafaga = redisRafagaEnMemoria();
  const rafaga = opciones.memoriaRafaga ?? new MemoriaRafaga(redisRafaga.cliente, { warn: () => undefined });
  const casos = Object.assign(new CasosTurno(db, {} as Colas, configuracion, chatwoot, crm, agente, rafaga as never, voz, opciones.vision), { recomprobacionVitalMs: 0 });
  if (nombre === 'produccion') casos.cargarAreas = () => cargarMapaAreas(CARPETA_CEREBRO, ARCHIVO_AREAS);
  const trabajo = (p: PasoEscenario, mensajeId: string): TrabajoTurno => ({
    mensajeId,
    conversacionId: p.conversacion,
    texto: p.texto,
    estadoChatwoot: 'pending',
    telefono: '+570000000000',
    contactoId: '77',
    nombre: 'Persona',
    inboxId: p.inboxId ?? '3',
    creadoEn: new Date(horaDelPaso(p)).toISOString(),
    ...(p.adjunto ? { adjunto: p.adjunto } : {}),
    ...(p.estadoChatwoot ? { estadoChatwoot: p.estadoChatwoot } : {}),
    ...(p.iaApagada ? { iaApagada: true } : {}),
    ...(p.audio ? { adjunto: ['audio'], audio: { url: 'https://chatwoot.invalid/nota.ogg', tipo: 'audio/ogg', bytes: 2_000 } } : {}),
    ...(p.asignadoAlLlegar !== undefined ? { asignadoAlLlegar: p.asignadoAlLlegar } : {}),
    ...(p.foto
      ? { adjunto: ['image'], imagen: { url: `https://chatwoot.invalid/rails/active_storage/blobs/redirect/${mensajeId}/foto`, tipo: p.foto.tipo ?? 'image/jpeg', bytes: p.foto.bytes ?? 2_000 } }
      : {}),
    ...(p.anuncio ? { anuncio: p.anuncio } : {}),
  });
  const cerrar = async () => {
    relojNatural.ahora = relojAntes;
    relojAgenda.ahora = relojAgendaAntes;
    await base.pg.close();
  };
  return { casos, rafaga, redisRafaga, llamadas, momentos, reloj, peticiones, anotar, trabajo, cerrar, db };
}

/** Lo que hace el webhook con un entrante con texto antes de encolarlo (ControladorWebhook): apuntarlo en la ráfaga. */
export async function webhook(m: Montaje, t: TrabajoTurno): Promise<void> {
  if (t.texto) await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
}

/** Los ids de Chatwoot del escenario, uno por paso y en orden. */
export function idsDelEscenario(pasos: readonly PasoEscenario[] = ESCENARIO): string[] {
  return pasos.map((_, i) => String(70_001 + i));
}

/**
 * Hoy (y con espera 0): cada mensaje, uno detrás de otro y en el orden del escenario, es un turno: el webhook lo
 * apunta y la cola lo procesa al momento.
 */
export async function correrMensajeAMensaje(nombre: NombreConfiguracion, opciones: OpcionesMontaje = {}, pasos: readonly PasoEscenario[] = ESCENARIO): Promise<Corrida> {
  const m = await montar(nombre, opciones);
  try {
    const ids = idsDelEscenario(pasos);
    const resultados: ResultadoTurno[] = [];
    for (const [i, p] of pasos.entries()) {
      const t = m.trabajo(p, ids[i]!);
      await webhook(m, t);
      resultados.push(await m.casos.procesar(t));
    }
    return { resultados, llamadas: m.llamadas };
  } finally {
    await m.cerrar();
  }
}

/** Un turno procesado por la cola simulada: de qué mensaje, cuándo (hora simulada) y qué devolvió. */
export interface TurnoSimulado {
  mensajeId: string;
  conversacion: string;
  enMs: number;
  resultado: ResultadoTurno;
}

/** Algo que pasa a una hora simulada, fuera de los mensajes (una persona responde, la cola reintenta…). */
export interface AccionSimulada {
  enMs: number;
  hacer: (m: Montaje, ahoraMs: number) => Promise<void> | void;
}

/** Opciones de la cola simulada. */
export interface OpcionesCola {
  /** Retraso (ms) entre el webhook de un mensaje y que la cola tome su trabajo (por id de Chatwoot). Por defecto 0. */
  retrasoCola?: Record<string, number>;
  /** Trabajos que se procesan otra vez a esa hora (una reentrega o un reintento), además del suyo. */
  repetir?: { mensajeId: string; enMs: number }[];
  /** Trabajos que se procesan dos veces a la vez a esa hora (dos réplicas con el mismo trabajo). */
  aLaVez?: string[];
  acciones?: AccionSimulada[];
  /** Hasta qué hora simulada se corre (por defecto, hasta que no queda nada). */
  hastaMs?: number;
}

/** Una fila de `turnos` al terminar la corrida. */
export interface FilaTurnoSimulada {
  mensajeId: string;
  conversacion: string;
  estado: string;
  motivo: string | null;
  flags: string[];
}

/** La corrida con la cola simulada: los turnos, el montaje (ya cerrado), con las llamadas y sus momentos, y la base al final. */
export interface CorridaSimulada {
  turnos: TurnoSimulado[];
  m: Montaje;
  ids: string[];
  /** Todas las filas de `turnos`, por id de Chatwoot. */
  filas: FilaTurnoSimulada[];
  /** `conversaciones.rafaga_en_espera` de cada conversación al terminar (`null`: ninguna esperando). */
  enEspera: Record<string, unknown>;
  /** Todo el texto que quedó en la base `agente` (para comprobar que no hay nada del cliente). */
  volcado: string;
}

/**
 * La cola de turnos con un reloj simulado, sin dormir: cada mensaje llega a su hora (el webhook lo apunta en la
 * ráfaga y encola su trabajo), y cada trabajo se procesa a su hora; `EsperarTurno` / `EsperarRafaga` lo vuelven a
 * poner `ms` después, como `moveToDelayed` de BullMQ; otro error, el reintento de BullMQ (2 s, 4 s, 8 s…, 5 intentos).
 * El reloj del agente (`CasosTurno.ahoraMs`) y el de las llamadas son el simulado. Para las pruebas de y para
 * quien reproduzca conversaciones con la espera encendida.
 */
export async function correrConCola(
  nombre: NombreConfiguracion,
  pasos: readonly PasoEscenario[],
  opciones: OpcionesMontaje & OpcionesCola = {},
): Promise<CorridaSimulada> {
  const { EsperarTurno } = await import('../src/nucleo/colas');
  const m = await montar(nombre, opciones);
  const ids = idsDelEscenario(pasos);
  let ahora = Math.min(...pasos.map(horaDelPaso));
  m.reloj.ahora = () => ahora;
  (m.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => ahora;
  type Evento = { en: number; orden: number; correr: () => Promise<void> };
  const agenda: Evento[] = [];
  let orden = 0;
  const poner = (en: number, correr: () => Promise<void>) => agenda.push({ en, orden: (orden += 1), correr });
  const turnos: TurnoSimulado[] = [];
  const procesar = async (t: TrabajoTurno, intento: number): Promise<void> => {
    try {
      const resultado = await m.casos.procesar(t);
      turnos.push({ mensajeId: t.mensajeId, conversacion: t.conversacionId, enMs: ahora, resultado });
    } catch (error) {
      if (error instanceof EsperarTurno) {
        poner(ahora + error.ms, () => procesar(t, intento));
        return;
      }
      if (intento >= 5) throw error;
      poner(ahora + 2_000 * 2 ** (intento - 1), () => procesar(t, intento + 1));
    }
  };
  pasos.forEach((p, i) => {
    const t = m.trabajo(p, ids[i]!);
    const llega = horaDelPaso(p);
    poner(llega, async () => {
      await webhook(m, t);
      const retraso = opciones.retrasoCola?.[t.mensajeId] ?? 0;
      const tomar = async () => (opciones.aLaVez?.includes(t.mensajeId) ? void (await Promise.all([procesar(t, 1), procesar(t, 1)])) : procesar(t, 1));
      if (retraso > 0) poner(llega + retraso, tomar);
      else await tomar();
    });
    for (const r of opciones.repetir ?? []) if (r.mensajeId === t.mensajeId) poner(r.enMs, () => procesar(t, 1));
  });
  for (const a of opciones.acciones ?? []) poner(a.enMs, async () => a.hacer(m, ahora));
  let filas: FilaTurnoSimulada[] = [];
  const enEspera: Record<string, unknown> = {};
  let volcado = '';
  try {
    for (let vueltas = 0; agenda.length; vueltas++) {
      if (vueltas > 10_000) throw new Error('la cola simulada no termina');
      agenda.sort((a, b) => a.en - b.en || a.orden - b.orden);
      const siguiente = agenda.shift()!;
      if (opciones.hastaMs !== undefined && siguiente.en > opciones.hastaMs) break;
      ahora = Math.max(ahora, siguiente.en);
      await siguiente.correr();
    }
    const q = (sql: string) => (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(sql, []);
    filas = (await q(`SELECT chatwoot_mensaje_id::text AS m, chatwoot_conversacion_id::text AS c, estado, motivo, flags FROM turnos ORDER BY chatwoot_mensaje_id`)).rows.map((f) => ({
      mensajeId: String(f['m']),
      conversacion: String(f['c']),
      estado: String(f['estado']),
      motivo: (f['motivo'] as string | null) ?? null,
      flags: (f['flags'] as string[] | null) ?? [],
    }));
    for (const f of (await q(`SELECT chatwoot_conversacion_id::text AS c, rafaga_en_espera FROM conversaciones`)).rows) enEspera[String(f['c'])] = f['rafaga_en_espera'] ?? null;
    volcado = JSON.stringify([(await q(`SELECT * FROM turnos`)).rows, (await q(`SELECT * FROM conversaciones`)).rows]);
  } finally {
    await m.cerrar();
  }
  return { turnos, m, ids, filas, enEspera, volcado };
}

export const REFERENCIA_ESPERA_0 = join(__dirname, 'e-buf-referencia-espera-0.json');

/** Lo que guarda la referencia: la base, el escenario y una corrida por configuración. */
export interface Referencia {
  base: string;
  escenario: readonly PasoEscenario[];
  corridas: Record<NombreConfiguracion, Corrida>;
}

// Grabar la referencia (solo sobre el código de antes de): GRABAR_EBUF=1 npx tsx test/e-buf-escenario.ts
if (require.main === module && process.env['GRABAR_EBUF'] === '1') {
  void (async () => {
    const corridas = { produccion: await correrMensajeAMensaje('produccion'), defecto: await correrMensajeAMensaje('defecto') };
    const referencia: Referencia = { base: process.env['BASE_EBUF'] ?? 'referencia', escenario: ESCENARIO, corridas };
    writeFileSync(REFERENCIA_ESPERA_0, JSON.stringify(referencia, null, 1) + '\n');
    for (const [k, c] of Object.entries(corridas)) console.log(`referencia ${k}: ${c.resultados.length} turnos, ${c.llamadas.length} llamadas`);
  })();
}
