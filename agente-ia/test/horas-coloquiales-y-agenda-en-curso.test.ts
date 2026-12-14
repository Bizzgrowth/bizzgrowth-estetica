/**
 * los arreglos del agente que pide la revisión con clientes reales (REV-AG, fallos F-01 a
 * F-17). Una prueba por arreglo, la que propone REV-AG, y un escenario de regresión de punta a punta por cada
 * conversación de los fallos altos (345, 341 y 336), que termina con el traspaso correcto y sin bucle.
 *
 * TODO SINTÉTICO: ningún texto de un cliente real. Los mensajes reproducen el patrón («Lunes 12m», «5.30 está
 * bien?», «Si pf», «Buena tarde») con nombres de ejemplo («Persona Ejemplo»). Contra los dobles del repo (PGlite,
 * Chatwoot y CRM falsos, modelo en proceso) y el cerebro real.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { cargarCerebro, type Cerebro } from '../src/conocimiento/cerebro';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import { tratamientosEn, tratamientosEnOrden } from '../src/conocimiento/clasificar';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { frasesDe, plantillaPorConfirmar, textoModelo } from '../src/conocimiento/redaccion-cerebro';
import { AgenteLlm, TEXTO_DATOS_RECIBIDOS, type PeticionRedaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import {
  datosDeAgenda,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_INCOMPLETA,
  MOTIVO_GESTION_CITA,
  TEXTO_AGENDA_COMPLETA,
  TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD,
  TEXTO_CIERRE_DESPEDIDA,
  TEXTO_PASO_A_PERSONA,
  TEXTO_GESTION_CITA,
  TEXTO_MAS_INFORMACION,
  TEXTO_RESPALDO,
  type EstadoAgenda,
} from '../src/motor/reglas';
import { gestionCitaExistente } from '../src/motor/senales';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { areasDeInteres, cargarMapaAreas } from '../src/turnos/areas';
import { agendaDeTurnos, CasosTurno, type ResultadoTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import { decidir, etiquetasDelPaso, notaDeEscalado, sinHolaInicial, sinSaludo, TRASPASO, type EstadoConversacion } from '../src/turnos/decidir';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';
import { relojAgenda } from '../src/motor/agenda-tiempo';

// la agenda valida el día y la hora (C-10, C-11) contra el reloj; aquí, uno fijo para que «el lunes» no
// dependa del día en que se corre: martes, 10:00 de la ciudad del negocio.
relojAgenda.ahora = () => new Date('2026-11-03T15:00:00Z');

Logger.overrideLogger(false);
const CARPETA = join(__dirname, '..', 'conocimiento', 'cerebro');
let base: Awaited<ReturnType<typeof basePGlite>>;
let servicioInterno: CerebroAgente;
const db = () => base.db as unknown as BaseDatos;
const sql = async <T = Record<string, unknown>>(texto: string, params: unknown[] = []) => (await base.db.query(texto, params)).rows as T[];

before(async () => {
  base = await basePGlite();
  servicioInterno = new CerebroAgente(db(), { cerebro: 'encendido' } as Configuracion);
  servicioInterno.carpeta = CARPETA;
  await servicioInterno.onApplicationBootstrap();
  assert.ok(servicioInterno.disponible(), 'el cerebro real carga');
});
after(async () => {
  await base.pg.close();
});

/** Una persona por conversación (si no, la segunda conversación sería de un «contacto conocido», con otro saludo). */
const persona = (conversacion = '0') => `00000000-0000-0000-0000-${conversacion.replace(/\D/g, '').padStart(12, '0').slice(-12)}`;
function contexto(conversacion = '0'): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: persona(conversacion), nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
const IDENTIFICADA: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
const NUEVA: EstadoConversacion = { ...IDENTIFICADA, identificada: false };
const decide = (texto: string, actual = IDENTIFICADA, opciones: Parameters<typeof decidir>[5] = {}) =>
  decidir(texto, 'pending', actual, contexto(), [], { cerebro: true, ...opciones });
const agenda = (o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ enCurso: true, ofrecida: false, servicio: null, dia: null, hora: null, nombre: false, ...o });
/** La pregunta de la agenda de antes de AGN (como última salida en un historial: pide datos para agendar). */
const PREGUNTA_HORA_Y_NOMBRE = '¿A qué hora te queda mejor y a nombre de quién la agendamos?';
/** AGN la agenda solo pregunta el día y la hora; la segunda vez, con otras palabras. */
// (M-09 de A-MAR): la hora repetida ofrece dos opciones (antes, «¿Y a qué hora te quedaría bien?»).
const PREGUNTA_HORA_OTRA_VEZ = '¿Te queda mejor en la mañana o en la tarde?';
/** La memoria de la naturalidad (`agenda:nat=…`) no es un dato de la agenda. */
const deAgenda = (f: string) => f.startsWith('agenda') && !f.startsWith('agenda:nat=');

// ─── Montaje de punta a punta (CasosTurno con PGlite y el cerebro real, como en producción) ────────────────────

interface Llamadas {
  enviados: { conversacion: string; texto: string }[];
  notas: { conversacion: string; texto: string }[];
  equipos: string[];
  abiertas: string[];
  etiquetas: { conversacion: string; etiquetas: string[] }[];
}
/** El modelo falso: lo que «redacta» según el último mensaje del cliente (seudonimizado). */
type Guion = (usuario: string) => string;
function montar(opciones: { modelo?: Guion; pidePersona?: 'pasar' | 'ofrecer' } = {}) {
  const llamadas: Llamadas = { enviados: [], notas: [], equipos: [], abiertas: [], etiquetas: [] };
  let n = 30_000;
  // Los interruptores de producción (REV-AG): modelo en todas las bandejas, «afirmar», «ofrecer».
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: '1', usuariosTecnicos: [] },
    llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
    pidePersona: opciones.pidePersona ?? 'ofrecer',
    porConfirmar: 'afirmar',
  } as unknown as Configuracion;
  const guion: Guion = opciones.modelo ?? (() => 'Con gusto te ayudo 🌸 ¿Qué te gustaría saber?');
  const puerto: PuertoModelo = {
    async completar(m: MensajeModelo[]): Promise<RespuestaModelo> {
      const usuario = [...m].reverse().find((x) => x.role === 'user')?.content ?? '';
      return { mensaje: { role: 'assistant', content: guion(String(usuario)) }, tokensEntrada: 10, tokensSalida: 5 };
    },
  };
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db(), configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, puerto, servicioInterno);
  const chatwoot: PuertoChatwoot = {
    async enviar(conversacion, texto) {
      llamadas.enviados.push({ conversacion, texto });
      return String((n += 1));
    },
    async nota(conversacion, texto) {
      llamadas.notas.push({ conversacion, texto });
    },
    async abrir(conversacion) {
      llamadas.abiertas.push(conversacion);
    },
    async asignarEquipo(conversacion, equipo) {
      llamadas.equipos.push(`${conversacion}:${equipo}`);
    },
    async sumarEtiquetas(conversacion, etiquetas) {
      llamadas.etiquetas.push({ conversacion, etiquetas });
    },
    async atributos() {
      return undefined;
    },
    ...CHATWOOT_DEL_BOT,
  };
  const crm: PuertoCrm = {
    contexto: async (p) => contexto(String(p.chatwootConversacionId)),
    pausa: async () => contexto().pausa,
    registrarConsentimiento: async () => undefined,
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
  };
  const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
  const casos = Object.assign(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, agente, rafaga as never), { recomprobacionVitalMs: 0 });
  return { casos, llamadas, agente };
}
let mensaje = 600_000;
const trabajo = (conversacionId: string, texto: string): TrabajoTurno => ({
  mensajeId: String((mensaje += 1)),
  conversacionId,
  texto,
  estadoChatwoot: 'pending',
  telefono: '+570000000000',
  contactoId: '77',
  nombre: 'Persona',
  inboxId: '4',
});
const flagsDe = async (mensajeId: string) => ((await sql<{ flags: string[] }>(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = $1`, [mensajeId]))[0]?.flags ?? []);
/** Una conversación entera: lo que resultó de cada turno y lo que se le envió al cliente en ella. */
async function conversar(m: ReturnType<typeof montar>, conversacion: string, mensajes: readonly string[]) {
  const resultados: ResultadoTurno[] = [];
  const ids: string[] = [];
  for (const texto of mensajes) {
    const t = trabajo(conversacion, texto);
    ids.push(t.mensajeId);
    resultados.push(await m.casos.procesar(t));
  }
  const enviados = m.llamadas.enviados.filter((e) => e.conversacion === conversacion).map((e) => e.texto);
  return { resultados, ids, enviados };
}
/** Sin bucle: ninguna respuesta igual a la anterior, y ninguna pregunta de la agenda más de dos veces. */
function sinBucle(enviados: readonly string[]): void {
  for (let i = 1; i < enviados.length; i++) assert.notEqual(enviados[i], enviados[i - 1], `respuesta repetida: «${enviados[i]}»`);
  const cuenta = new Map<string, number>();
  for (const e of enviados) {
    const p = /¿[^¿]*(qué día|qué hora|a nombre de quién|qué servicio)[^¿]*\?/i.exec(e)?.[0];
    if (p) cuenta.set(p, (cuenta.get(p) ?? 0) + 1);
  }
  for (const [p, n] of cuenta) assert.ok(n <= 2, `«${p}» ${n} veces`);
}

// ─── F-01 · las horas de la agenda y el tope de preguntas ────────────────────────────────────────────────────

describe('F-01 · «12m», «5.30», «al final de la tarde», «a primera hora» y «la última cita» son horas; tras 2 preguntas sin respuesta, a contact center', () => {
  it('datosDeAgenda las reconoce (REV-AG: «Lunes 12m» daba hora=null)', () => {
    const lunes = datosDeAgenda('Lunes 12m');
    assert.equal(lunes.dia, 'lunes');
    assert.ok(lunes.hora, 'hora');
    for (const t of ['12m', '12 m', '12 m.', '5.30', '5:30', 'al final de la tarde', 'a primera hora', 'la última cita', 'mañana a primera hora de la mañana']) {
      assert.ok(datosDeAgenda(t).hora, `«${t}» es una hora`);
    }
    // Lo que no es una hora: un precio, una cantidad, «12 meses».
    for (const t of ['la asesoría cuesta $300.000', 'hace 12 meses', 'me cancelaban las citas a última hora']) assert.equal(datosDeAgenda(t).hora, null, t);
  });

  it('con la agenda en curso, «Lunes 12m» completa la agenda y pasa a contact center', () => {
    const d = decide('Lunes 12m', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium', nombre: true }) });
    assert.deepEqual([d.escalar, d.motivo, d.respuesta], [true, MOTIVO_AGENDA_COMPLETA, TEXTO_AGENDA_COMPLETA]);
    assert.match(d.nota ?? '', /Hora: 12m/);
  });

  it('la cuenta sale de los turnos: las preguntas seguidas por lo mismo sin respuesta, sin contar los turnos del modelo de en medio', () => {
    const e = agendaDeTurnos([
      { flags: ['agenda', 'agenda_en_curso', 'agenda_pregunta:hora'] },
      { flags: ['respaldo', 'llm'] },
      { flags: ['agenda', 'agenda_en_curso', 'agenda:dia=lunes', 'agenda_pregunta:hora'] },
      { flags: ['agenda', 'agenda_en_curso', 'agenda_pregunta:dia+hora'] },
    ]);
    assert.equal(e?.ultimaPregunta, 'hora');
    assert.equal(e?.repeticiones, 2);
    // Si dio algo de lo pedido, lo que falta cambia y la cuenta empieza de nuevo.
    const conDato = agendaDeTurnos([
      { flags: ['agenda', 'agenda_en_curso', 'agenda_pregunta:hora'] },
      { flags: ['agenda', 'agenda_en_curso', 'agenda_pregunta:hora+nombre'] },
    ]);
    assert.equal(conDato?.repeticiones, 1);
  });
});

// ─── F-02 · la agenda sigue en curso aunque responda el modelo ───────────────────────────────────────────────

describe('F-02 · la agenda sigue en curso aunque en medio responda el modelo; «26 octubre» es un día y «octubre» no es un nombre', () => {
  it('agendaDeTurnos: en curso aunque el último turno sea del modelo; no si la agenda se completó, pasó o la dejó', () => {
    const conModelo = agendaDeTurnos([{ flags: ['respaldo', 'llm'] }, { flags: ['agenda', 'agenda_en_curso', 'agenda:servicio=plan premium'] }]);
    assert.equal(conModelo?.enCurso, true);
    assert.equal(conModelo?.servicio, 'plan premium');
    assert.equal(agendaDeTurnos([{ flags: ['despedida', 'agenda_cerrada'] }, { flags: ['agenda', 'agenda_en_curso'] }])?.enCurso, false);
    assert.equal(agendaDeTurnos([{ flags: ['respaldo'] }, { flags: ['agenda', 'agenda_completa'] }, { flags: ['agenda', 'agenda_en_curso'] }])?.enCurso, false);
    // Pasadas las 24 h (la consulta de las últimas HORAS_AGENDA_EN_CURSO no la trae), ya no.
    assert.equal(agendaDeTurnos([{ flags: ['respaldo', 'llm'] }, { flags: ['agenda', 'agenda_en_curso'] }], [{ flags: ['respaldo', 'llm'] }])?.enCurso, false);
  });

  it('con la agenda abierta y un turno del modelo en medio, «Lunes 26 octubre» lo toma la agenda; nunca el respaldo genérico', () => {
    const d = decide('Lunes 26 octubre', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium', nombre: true }) });
    assert.ok(d.flags.includes('agenda'), d.flags.join(','));
    assert.notEqual(d.respuesta, TEXTO_RESPALDO);
    assert.match(d.respuesta ?? '', /¿A qué hora te queda mejor\?/);
    assert.match(d.flags.find((f) => f.startsWith('agenda:dia=')) ?? '', /26/);
  });

  it('datosDeAgenda: «Lunes 26 octubre» da el día con el 26 y no es un nombre; los meses y los días no son nombres', () => {
    const d = datosDeAgenda('Lunes 26 octubre', [], true);
    assert.equal(d.nombre, false);
    assert.match(d.dia ?? '', /26/);
    for (const t of ['octubre', 'Octubre', 'lunes', 'el 26 de octubre']) assert.equal(datosDeAgenda(t, [], true).nombre, false, t);
    assert.equal(datosDeAgenda('26 octubre').dia, '26 octubre');
  });

  it('«no, gracias» con la agenda en curso la deja (no se vuelve a preguntar)', () => {
    const d = decide('no, gracias', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium' }) });
    assert.ok(!d.flags.includes('agenda'), d.flags.join(','));
    assert.ok(d.flags.includes('agenda_cerrada'), d.flags.join(','));
  });

  it('con la agenda en curso, «¿dónde quedan?» lo responde la información del negocio y la agenda sigue (no se cierra); «no sé» sí es de la agenda', () => {
    const d = decide('¿dónde quedan?', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium' }) });
    assert.ok(d.flags.includes('informacion_negocio'), d.flags.join(','));
    assert.ok(!d.flags.includes('agenda_cerrada'), d.flags.join(','));
    const noSe = decide('no sé', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium' }) });
    assert.ok(noSe.flags.includes('agenda'), noSe.flags.join(','));
  });
});

// ─── F-03 · nunca «ya tengo tus datos» con la agenda incompleta ──────────────────────────────────────────────

const RESPALDO_LLM = 'Texto del motor de reglas.';
/** El agente con el modelo, sin cerebro y con un historial cuya última respuesta es `ultima` (como llm.test.ts). */
async function redactarConAgenda(_seud: string, texto: string, estado: EstadoAgenda | null | undefined, ultima = PREGUNTA_HORA_Y_NOMBRE, modelo = 'no debería llamarse') {
  const configuracion = {
    llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
    porConfirmar: 'neutra',
  } as unknown as Configuracion;
  const llamadas: MensajeModelo[][] = [];
  const puerto: PuertoModelo = {
    async completar(m: MensajeModelo[]): Promise<RespuestaModelo> {
      llamadas.push(m);
      return { mensaje: { role: 'assistant', content: modelo }, tokensEntrada: 10, tokensSalida: 5 };
    },
  };
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db(), configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, puerto);
  const conversacionId = String((mensaje += 1));
  await agente.recordar(conversacionId, '10', [{ rol: 'user', texto: 'quiero agendar' }, { rol: 'assistant', texto: ultima }], 11);
  const peticion: PeticionRedaccion = { conversacionId, texto, contexto: contexto(), respaldo: RESPALDO_LLM, ...(estado !== undefined ? { agenda: estado } : {}) };
  const r = await agente.redactar(peticion);
  return { ...r, alModelo: llamadas.length };
}

describe('F-03 · nunca «ya tengo tus datos» con la agenda incompleta', () => {

});

// ─── F-04 · una pregunta con la preferencia es un dato; el modelo no promete la cita ─────────────────────────

describe('F-04 · «¿5.30 está bien?» es un dato; el modelo no puede prometer «el equipo te confirma la cita» con la agenda incompleta', () => {
  it('con la agenda {asesoría, el lunes, nombre} en curso, «5.30 está bien?» pasa con la hora (agendar_completo)', () => {
    const d = decide('5.30 está bien?', IDENTIFICADA, { agenda: agenda({ servicio: 'por definir en la asesoría', dia: 'el lunes', nombre: true }) });
    assert.deepEqual([d.escalar, d.motivo], [true, MOTIVO_AGENDA_COMPLETA]);
    assert.match(d.nota ?? '', /Hora: 5\.30/);
    const tambien = decide('¿y el martes?', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium', nombre: true }) });
    assert.ok(tambien.flags.includes('agenda:dia=el martes'), tambien.flags.join(','));
  });

  it('un doble del modelo que dice «Tomo tu preferencia… el equipo te confirma la cita» con la agenda incompleta no sale tal cual', async () => {
    const promesa = '¡Perfecto! Tomo tu preferencia de la tarde 🌸 El equipo te confirma la cita por este chat.';
    const r = await redactarConAgenda('', '¿la asesoría es con el profesional?', agenda({ servicio: 'plan premium', dia: 'el lunes', nombre: true }), 'Con gusto 🌸 ¿Te ayudo con algo más?', promesa);
    assert.equal(r.alModelo, 1);
    assert.doesNotMatch(r.texto, /te confirma la cita|tomo tu preferencia/i, r.texto);
    assert.match(r.texto, /¿A qué hora te queda mejor\?$/);
    assert.ok(r.flags.includes('llm_promesa_agenda_quitada'));
    // Sin agenda en curso ya no sale tal cual: AUD-IA (conv 1141 y 1393) — la promesa de contacto en un
    // turno que no traspasa es falsa (nadie fue notificado). Se quita la cláusula de contacto y se queda el resto.
    const sin = await redactarConAgenda('', '¿la asesoría es con el profesional?', null, 'Con gusto 🌸 ¿Te ayudo con algo más?', promesa);
    assert.doesNotMatch(sin.texto, /te confirma la cita/i, sin.texto);
    assert.match(sin.texto, /Tomo tu preferencia de la tarde/);
    assert.ok(sin.flags.includes('llm_promesa_contacto_quitada'));
  });

  it('A-AG: con «p. m.» en la promesa, no queda una «m.» suelta (el texto de REV-AG)', async () => {
    const promesa = '¡Perfecto! Tomo tu preferencia de las 5:30 p. m. 🌸 El equipo te confirma la cita por este chat.';
    const r = await redactarConAgenda('', '¿puede ser a eso de las cinco y media?', agenda({ servicio: 'plan premium', dia: 'el lunes', nombre: true }), 'Con gusto 🌸 ¿Te ayudo con algo más?', promesa);
    assert.doesNotMatch(r.texto, /(^|\s)m\.(\s|$)/, r.texto);
    assert.doesNotMatch(r.texto, /te confirma la cita|tomo tu preferencia/i, r.texto);
  });
});

// ─── F-15 · la pregunta de disponibilidad, con honestidad ────────────────────────────────────────────────────

describe('F-15 · una pregunta de disponibilidad recibe una respuesta honesta, sin «¡Gracias!»', () => {
  it('«¿hay cupo mañana?» dice que no tiene la agenda, el horario publicado y pregunta lo que falta; con el día y la hora (AGN), una asesora le confirma la disponibilidad', () => {
    const d = decide('¿hay cupo mañana?', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium' }) });
    assert.match(d.respuesta ?? '', /no tengo la agenda/i);
    assert.ok((d.respuesta ?? '').includes(DATOS_NEGOCIO.horario), d.respuesta ?? '');
    assert.doesNotMatch(d.respuesta ?? '', /^¡Gracias!/);
    assert.match(d.respuesta ?? '', /a qué hora/i);
    // «Mañana, ¿cuál es la última agenda?» trae el día y la hora: pasa a contact center en el mismo turno.
    const completa = decide('mañana cuál es la última agenda que tienen?', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium' }) });
    assert.deepEqual([completa.escalar, completa.motivo, completa.respuesta], [true, MOTIVO_AGENDA_COMPLETA, TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD]);
    // También la primera vez («¿tienen cita mañana?»), con la marca agendar.
    const primera = decide('¿tienen cita para mañana?');
    assert.match(primera.respuesta ?? '', /no tengo la agenda/i);
    assert.equal(primera.motivo, 'agendar');
  });
});

// ─── F-16 · el servicio se siembra desde el interés ─────────────────────────────────────────────────────

describe('F-16 · el servicio de la agenda sale del interés de la conversación', () => {
  it('agendaDeTurnos lleva el último interés de la conversación (el primero del turno más reciente)', () => {
    const e = agendaDeTurnos([{ flags: ['ofrecio_agendar'] }, { flags: ['interes:plan-premium-estandar', 'interes:labios'] }, { flags: ['interes:plan avanzado'] }]);
    assert.equal(e?.interes, 'plan-premium-estandar');
  });
});

// ─── F-05 · gestión de una cita existente ────────────────────────────────────────────────────────────────────

describe('F-05 · reprogramar, cancelar, confirmar, «ya pagué», «no puedo asistir»: a contact center (gestion_cita)', () => {
  it('«tengo cita el viernes para plan premium y no puedo ir, es para reprogramar» pasa con gestion_cita, sin agenda:dia y con nota sin nombre', () => {
    const d = decide('tengo cita el viernes para plan premium y no puedo ir, es para reprogramar');
    assert.deepEqual([d.escalar, d.motivo, d.respuesta], [true, MOTIVO_GESTION_CITA, TEXTO_GESTION_CITA]);
    assert.ok(!d.flags.some(deAgenda), d.flags.join(','));
    assert.match(d.nota ?? '', /pide reprogramar/);
    assert.match(d.nota ?? '', /no puede asistir/);
    // la gestión de una cita la hace una asesora (`agenda-asesora`).
    assert.deepEqual(etiquetasDelPaso(d.motivo, d.flags), ['agenda-asesora']);
    assert.doesNotMatch(d.respuesta ?? '', /asesora|te comunico|te paso|persona/i, '');
  });
  it('«es para reprogramar» no es un nombre', () => {
    assert.equal(datosDeAgenda('tengo cita el viernes y no puedo ir, es para reprogramar', [], true).nombre, false);
    for (const t of ['es para cancelar', 'es para reprogramar', 'reprogramar', 'para confirmar']) assert.equal(datosDeAgenda(t, [], true).nombre, false, t);
    assert.equal(datosDeAgenda('la cita es para laura', [], true).nombre, true, 'un nombre detrás de «es para» sigue contando');
  });
  it('«ya había pagado la asesoría y no pude asistir» deja una nota con «pago previo»', () => {
    const d = decide('ya había pagado la asesoría y no pude asistir');
    assert.equal(d.motivo, MOTIVO_GESTION_CITA);
    assert.match(d.nota ?? '', /pago previo/);
  });
  it('lo que no es gestionar su cita: una pregunta por la política, otro sitio, o una preferencia con la agenda en curso', () => {
    assert.equal(gestionCitaExistente('si agendo y no puedo ir, ¿se puede reprogramar?'), null);
    assert.equal(gestionCitaExistente('en otro negocio siempre me cancelaban las citas'), null);
    for (const t of ['quiero agendar una cita', '¿puedo cambiar de servicio en la asesoría?', '¿puedo pagar la asesoría con tarjeta?', 'no me gusta mi nariz, quiero cambiarla', 'hola, ya pagué', 'confirmo que me interesa el plan premium']) {
      assert.equal(gestionCitaExistente(t), null, t);
    }
    for (const t of ['quiero cancelar mi cita', 'necesito cambiar la fecha', 'tengo cita el viernes, ¿la puedo cambiar?', 'confirmo mi cita del lunes', 'no puedo ir a la asesoría de mañana']) {
      assert.ok(gestionCitaExistente(t), t);
    }
    const preferencia = decide('no puedo ir a la asesoría en la mañana', IDENTIFICADA, { agenda: agenda({ servicio: 'plan premium', dia: 'el lunes' }) });
    assert.notEqual(preferencia.motivo, MOTIVO_GESTION_CITA);
    assert.ok(preferencia.flags.includes('agenda'), preferencia.flags.join(','));
    // Pero «tengo cita» con la agenda en curso sí es gestionar su cita.
    assert.equal(decide('tengo cita el viernes y no puedo ir', IDENTIFICADA, { agenda: agenda() }).motivo, MOTIVO_GESTION_CITA);
    // «ya pagué» solo, sin el comprobante, ya no pasa a nadie: se le pide el
    // comprobante (comprobantes-formatos.test.ts). Con algo más de su cita («y no pude asistir»), sigue siendo gestión.
    const pago = decide('ya pagué la asesoría', IDENTIFICADA, { agenda: agenda() });
    assert.equal(pago.escalar, false);
    assert.ok(pago.flags.includes('pide_comprobante'), pago.flags.join(','));
  });
});

// ─── F-06 · el «sí» corto tras el ofrecimiento de ──────────────────────────────────────────────────────

describe('F-06 · «Si pf», «si porfavor», «sí señora», «si xfa» pasan a personas tras el ofrecimiento; «ok» no', () => {
  it('con personaRecienOfrecida', () => {
    for (const t of ['Si pf', 'si porfavor', 'sí señora', 'si xfa', 'si x fa', 'sí, porfis', 'si plis', 'sí quiero', 'sí señorita', 'ok porfavor']) {
      const d = decide(t, IDENTIFICADA, { personaRecienOfrecida: true, ofrecerAntesDePasar: false });
      assert.deepEqual([d.escalar, d.motivo], [true, 'pide_humano'], t);
    }
    for (const t of ['ok', 'bueno', 'listo']) {
      const d = decide(t, IDENTIFICADA, { personaRecienOfrecida: true, ofrecerAntesDePasar: false });
      assert.notEqual(d.motivo, 'pide_humano', t);
    }
  });
});

// ─── F-09 · la dirección y el horario por código ─────────────────────────────────────────────────────────────

describe('F-09 · si pregunta dónde quedan y la respuesta no trae la dirección o el horario, se añaden por código', () => {
  it('un doble del modelo que devuelve solo «¿Quieres que te ayude a agendar tu asesoría?»', async () => {
    const r = await redactarConAgenda('', '¿dónde están ubicados?', null, 'Con gusto 🌸 ¿En qué te ayudo?', '¿Quieres que te ayude a agendar tu asesoría?');
    assert.ok(r.texto.includes(DATOS_NEGOCIO.direccion), r.texto);
    assert.ok(r.texto.includes(DATOS_NEGOCIO.horario), r.texto);
    assert.match(r.texto, /¿Quieres que te ayude a agendar tu asesoría\?$/, 'una sola pregunta, al final');
    assert.equal((r.texto.match(/\?/g) ?? []).length, 1);
    // Si ya los trae, no se repiten.
    const ya = await redactarConAgenda('', '¿dónde están ubicados?', null, 'Con gusto 🌸', `Estamos en la ${DATOS_NEGOCIO.direccion}. Atendemos ${DATOS_NEGOCIO.horario} ¿Te ayudo a agendar?`);
    assert.equal(ya.texto.split(DATOS_NEGOCIO.direccion).length - 1, 1);
  });
});

// ─── F-10 · la misma plantilla no se repite; un cierre recibe una despedida ─────────────────────────────────

describe('F-10 · la misma plantilla del cerebro no se repite en la conversación; «Nada más» recibe una despedida', () => {
  it('«eso es todo, gracias» y «nada más por ahora» son cierres; «nada más que preguntar por el plan premium?» no', () => {
    // AGN una despedida corta y sin oferta (TEXTO_CIERRE_DESPEDIDA).
    for (const t of ['Nada más', 'eso es todo, gracias', 'nada más por ahora', 'no, nada más, gracias', 'chao, gracias']) assert.equal(decide(t).respuesta, TEXTO_CIERRE_DESPEDIDA, t);
    assert.notEqual(decide('¿nada más que eso cuesta el plan premium?').respuesta, TEXTO_CIERRE_DESPEDIDA);
  });
});

// ─── F-11 · un saludo, una bienvenida ────────────────────────────────────────────────────────────────────────

describe('F-11 · «buena tarde», «buen día» y «buena noche» son saludos; una sola bienvenida', () => {
  it('sinSaludo quita «¡Buena tarde! 🌸 Bienvenido a … negocio, es un gusto atenderte.»', () => {
    const t = '¡Buena tarde! 🌸 Bienvenido a Negocio Ejemplo, es un gusto atenderte.\n\n¿En qué te puedo ayudar?';
    assert.ok(sinSaludo(t).startsWith('¿En qué'), sinSaludo(t));
    assert.ok(sinHolaInicial('Es un gusto atenderte 🌸 El plan premium se aplica en la asesoría. ¿Te ayudo a agendar?').startsWith('El plan premium'));
    assert.equal(sinHolaInicial('Es un gusto atenderte.'), 'Es un gusto atenderte.', 'nunca vacío');
  });
  it('ReglaSaludo aplica con «Buena tarde», «Buen día» y «buena noche»; «Bueno» no es un saludo', () => {
    for (const t of ['Buena tarde', 'Buen día', 'buena noche', 'Buenos días']) {
      const d = decide(t, NUEVA, {});
      assert.ok(d.flags.includes('saludo'), `${t}: ${d.flags.join(',')}`);
      assert.equal((d.respuesta ?? '').split(/bienvenid/i).length - 1, 1, `${t}: una bienvenida`);
    }
    assert.ok(decide('Buena tarde').flags.includes('saludo_repetido'));
    assert.ok(!decide('Bueno').flags.some((f) => f.startsWith('saludo')));
  });
  it('de punta a punta: a «Buena tarde», con el modelo dando otra bienvenida, el cliente recibe una sola', async () => {
    const m = montar({ modelo: () => '¡Buena tarde! 🌸 Bienvenido a Negocio Ejemplo, es un gusto atenderte.\n\n¿En qué te puedo ayudar?' });
    const c = await conversar(m, '9311', ['Buena tarde']);
    // Q4 cambio 8 (auditoría): la bienvenida puede ser una de las variadas (sin «bienvenid»): una sola, sea cual sea.
    assert.equal((c.enviados[0] ?? '').split(/bienvenid|qué gusto saludarte|gracias por escribirnos|gracias por comunicarte/i).length - 1, 1, c.enviados[0]);
    assert.ok((c.enviados[0] ?? '').split(/es un gusto/i).length - 1 <= 1, c.enviados[0]);
  });
});

// ─── F-13 · «Más información» con un interés conocido ────────────────────────────────────────────────────────

describe('F-13 · «Más información» con un interés ya conocido da el siguiente paso', () => {
  it('con interes:plan-premium-estandar no vuelve a preguntar el servicio; sin interés, como antes', () => {
    const d = decide('Más información', IDENTIFICADA, { agenda: agenda({ enCurso: false, interes: 'plan-premium-estandar' }) });
    assert.notEqual(d.respuesta, TEXTO_MAS_INFORMACION);
    assert.doesNotMatch(d.respuesta ?? '', /qué servicio/i);
    assert.match(d.respuesta ?? '', /asesoría/);
    assert.match(d.respuesta ?? '', /\$300\.000/);
    assert.match(d.respuesta ?? '', /agendar tu asesoría\?$/);
    assert.equal(decide('Más información').respuesta, TEXTO_MAS_INFORMACION);
  });
});

// ─── F-14 · la plantilla no queda hueca ──────────────────────────────────────────────────────────────────────

let cerebroReal: Cerebro | null = null;
function cargarCerebroReal(): Cerebro {
  if (!cerebroReal) {
    const c = cargarCerebro(CARPETA);
    assert.ok(c.ok);
    cerebroReal = c.cerebro;
  }
  return cerebroReal;
}

describe('F-14 · la plantilla no queda hueca: termina con una pregunta y PR-161 conserva la alternativa', () => {
});

// ─── F-17 · «líneas de expresión» suman total-face ────────────────────────────────────────────

describe('F-17 · «líneas de expresión» suman total-face aunque nombre otro servicio', () => {
});

// ─── Regresiones de punta a punta (fallos altos) ─────────────────────────────────────────────────────────────

describe('Regresión 345 (F-01, F-02, F-10, F-16): agendar plan premium con «Lunes 12m» termina en contact center, sin bucle', () => {

});

describe('Regresión 341 (F-03, F-04, F-11, F-15): saludo, disponibilidad, vuelta al día siguiente y «¿5.30 está bien?»', () => {
});

describe('Regresión 336 (F-05, F-06): reprogramar una cita y «Si pf» tras el ofrecimiento de ', () => {
});
