/**
 * V-08 y v-06 (hoja de tareas del cliente por el equipo):
 *  · V-08: «bugg en mensaje inicial reiterativo interacción incial. mas practico. evitar botones, que aterrice
 *    solucione dudas y que si no hay dudas lleve directamente al agendamiento. solicitando datos del cliente días
 *    de la cita y fecha y hora. si tiene alguna emergencia pasarlo directamente a asesor humano».
 *  · v-06: «Agregar 2 botones de apagar de AI uno en chat y otro Global» (decisión: macros en Chatwoot que ponen
 *    la etiqueta `ia-apagada`; el global ya está en el CRM).
 *
 * B-1 (el saludo una sola vez), B-2 (sin menús), B-3 (agendar → equipo), B-5 (`ia-apagada`) y B-6 (`interes`).
 * Contra los dobles del repo (PGlite, Chatwoot y CRM falsos, modelo en proceso) y el cerebro real. Todo sintético.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Cerebro } from '../src/conocimiento/cerebro';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { textoModelo } from '../src/conocimiento/redaccion-cerebro';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { AVISO_DATOS } from '../src/motor/negocio';
import {
  datosDeAgenda,
  MOTIVO_AGENDA_COMPLETA,
  preguntaPorLoQueFalta,
  TEXTO_AGENDA_COMPLETA,
  TEXTO_AGENDAR,
  TEXTO_RESPALDO,
  TEXTO_SALUDO_CORTO,
  type EstadoAgenda,
} from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { agendaDeTurnos, CasosTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import {
  decidir,
  ENCABEZADO_CONTACTO_CONOCIDO,
  etiquetasDelPaso,
  IDENTIFICACION_TRAS_ASESORA,
  MOTIVO_IA_APAGADA,
  notaDeEscalado,
  redactaElModeloEnModo,
  resaludo,
  SALUDO_ASESORAS,
  sinSaludo,
  type Decision,
  type EstadoConversacion,
} from '../src/turnos/decidir';
import { clasificar } from '../src/turnos/evento';
import { formatearMensaje } from '../src/turnos/formato';
import { saludoEspejo } from '../src/turnos/naturalidad';
import { leerEstadoConversacion, motivoParaNoEnviar } from '../src/turnos/relectura';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { basePGlite, CHATWOOT_DEL_BOT, ecoDeLaGuia, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';

Logger.overrideLogger(false);
const CARPETA = join(__dirname, '..', 'conocimiento', 'cerebro');
let base: Awaited<ReturnType<typeof basePGlite>>;
let servicioInterno: CerebroAgente;
let cerebro: Cerebro;
const db = () => base.db as unknown as BaseDatos;
const sql = async <T = Record<string, unknown>>(texto: string, params: unknown[] = []) => (await base.db.query(texto, params)).rows as T[];

before(async () => {
  base = await basePGlite();
  servicioInterno = new CerebroAgente(db(), { cerebro: 'encendido' } as Configuracion);
  servicioInterno.carpeta = CARPETA;
  await servicioInterno.onApplicationBootstrap();
  const c = servicioInterno.disponible();
  assert.ok(c);
  cerebro = c;
  relojAgenda.ahora = () => new Date('2026-10-26T15:00:00Z');
});
after(async () => {
  relojAgenda.ahora = relojAgendaAntes;
  await base.pg.close();
});
// el horario de atención con un reloj fijo (lunes, 10:00 en la ciudad del negocio, en horario), como
// en los montajes de e-buf, t21 y t26: sin él, un turno dependería de la hora a la que se corre la prueba.
const relojAgendaAntes = relojAgenda.ahora;

const PERSONA = '00000000-0000-0000-0000-0000000008aa';
function contexto(id = PERSONA): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id, nombre: 'Laura Pérez', nueva: false },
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
/** Empieza con un saludo o una bienvenida (sin tildes, ignorando «¡» y emojis). */
const empiezaConSaludo = (t: string) => /^[\s¡🌸✨]*(hola|bienvenid|buen[oa]s)/i.test(t);

// ─── Montaje de punta a punta (CasosTurno con PGlite) ───────────────────────

interface Llamadas {
  enviados: { conversacion: string; texto: string }[];
  notas: { conversacion: string; texto: string }[];
  equipos: string[];
  abiertas: string[];
  etiquetas: { conversacion: string; etiquetas: string[] }[];
  atributos: { conversacion: string; valores: Record<string, string | null> }[];
  contextos: number;
}
function montar(
  opciones: {
    contexto?: (conversacion: string) => ContextoAgente;
    modelo?: string;
    modo?: 'produccion' | 'pruebas';
    etiquetasAlReleer?: () => string[];
    /** `AGENTE_AGENDA_TRASPASO` (por defecto, el del entorno: encendido). */
    agendaTraspaso?: 'encendido' | 'apagado';
  } = {},
) {
  const llamadas: Llamadas = { enviados: [], notas: [], equipos: [], abiertas: [], etiquetas: [], atributos: [], contextos: 0 };
  let n = 9_000;
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [] },
    llm: { modo: opciones.modo ?? 'pruebas', inboxesPrueba: ['99'], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
    pidePersona: 'pasar',
    porConfirmar: 'afirmar',
    ...(opciones.agendaTraspaso ? { agendaTraspaso: opciones.agendaTraspaso } : {}),
  } as unknown as Configuracion;
  const puerto: PuertoModelo = {
    async completar(m: MensajeModelo[]): Promise<RespuestaModelo> {
      return { mensaje: { role: 'assistant', content: opciones.modelo ?? ecoDeLaGuia(m) }, tokensEntrada: 10, tokensSalida: 5 };
    },
  };
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const a = new AgenteLlm(db(), configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, puerto, servicioInterno);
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
    async atributos(conversacion, valores) {
      llamadas.atributos.push({ conversacion, valores });
    },
    ...CHATWOOT_DEL_BOT,
    // A13: lo que dice la relectura de antes de enviar (H3), con las etiquetas de ese momento.
    ...(opciones.etiquetasAlReleer ? { conversacion: async () => ({ estado: 'pending', asignada: null, recientes: [], etiquetas: opciones.etiquetasAlReleer!() }) } : {}),
  };
  const crm: PuertoCrm = {
    contexto: async (p) => {
      llamadas.contextos += 1;
      return (opciones.contexto ?? (() => contexto()))(String(p.chatwootConversacionId));
    },
    pausa: async () => contexto().pausa,
    registrarConsentimiento: async () => undefined,
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
  };
  const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
  const casos = Object.assign(new CasosTurno(db(), {} as Colas, configuracion, chatwoot, crm, a, rafaga as never), { recomprobacionVitalMs: 0 });
  return { casos, llamadas };
}
let mensaje = 80_000;
const trabajo = (conversacionId: string, texto: string, extra: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
  mensajeId: String((mensaje += 1)),
  conversacionId,
  texto,
  estadoChatwoot: 'pending',
  telefono: '+573000000000',
  contactoId: '77',
  nombre: 'Laura',
  inboxId: '3',
  ...extra,
});
const flagsDe = async (mensajeId: string) => ((await sql<{ flags: string[] }>(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = $1`, [mensajeId]))[0]?.flags ?? []);

// ─── B-1 · el saludo una sola vez ───────────────────────────────────────────

describe('V-08 · B-1 · causa 1: las plantillas del cerebro con «¡Hola! Bienvenida a…» (con «afirmar») salen sin saludo a mitad de conversación', () => {
  const base: Decision = { respuesta: 'Texto del motor.', escalar: false, marca: false, motivo: null, flags: ['servicio'], consentimiento: null, marcarReferente: false, siguiente: IDENTIFICADA };

  it('sinSaludo no toca lo que no empieza con saludo: la respuesta de identidad, un «no» o una pregunta', () => {
    for (const t of ['Soy el asistente virtual del negocio; si prefieres, una persona del equipo te escribe.', 'no', '¿En qué te puedo ayudar?', 'Hola 🌸']) {
      assert.equal(sinSaludo(t), t);
    }
  });

});

describe('V-08 · B-1 · causa 2 y B-2: «hola» a mitad de conversación, corto y sin lista', () => {

  it('primer mensaje: el saludo una vez (sin «asistente virtual») y una sola pregunta, sin «Puedo contarte sobre…»', () => {
    const d = decide('hola', NUEVA);
    assert.doesNotMatch(d.respuesta ?? '', /asistente virtual/);
    assert.equal((d.respuesta ?? '').replace(/¿Cómo estás\?/, '').split('?').length - 1, 1, d.respuesta ?? '');
    assert.doesNotMatch(d.respuesta ?? '', /Puedo contarte/);
    assert.ok((d.respuesta ?? '').endsWith(AVISO_DATOS));
  });

  it('el respaldo: sin lista de temas y con una sola pregunta que acerca a la asesoría', () => {
    const d = decide('mmm vale');
    // AGN con el cerebro, su nombre delante la primera vez («Laura, con gusto te ayudo…»).
    assert.equal((d.respuesta ?? '').replace(/^Laura, c/, 'C'), TEXTO_RESPALDO);
    assert.equal((d.respuesta ?? '').split('?').length - 1, 1);
    assert.doesNotMatch(d.respuesta ?? '', /Puedo contarte|el horario y la ubicación/);
  });

  it('sin el cerebro (vuelta atrás), los textos ', () => {
    assert.match(decidir('hola', 'pending', IDENTIFICADA, contexto(), [], {}).respuesta ?? '', /Puedo contarte sobre nuestros servicios/);
  });
});

describe('V-08 · B-1 · causa 3: conversación nueva del mismo contacto', () => {

  it('con una asesora que ya escribió (causa 5) y contacto conocido: solo la identificación, sin aviso', () => {
    const d = decide('hola', NUEVA, { contactoConocido: true, asesoraEscribio: true });
    assert.ok(d.respuesta?.startsWith(IDENTIFICACION_TRAS_ASESORA), d.respuesta ?? '');
    assert.ok(!(d.respuesta ?? '').includes(AVISO_DATOS));
  });

});

// ─── B-3 · agendar → equipo ─────────────────────────────────────────────────

describe('V-08 · B-3 · los datos para agendar, por código', () => {

  it('la pregunta pide solo lo que falta y es una sola (AGN con la agenda por código, solo el día y la hora)', () => {
    assert.equal(preguntaPorLoQueFalta({ servicio: null, dia: null, hora: null, nombre: false }, true), '¿Qué día y a qué hora te queda mejor?');
    assert.equal(preguntaPorLoQueFalta({ servicio: null, dia: 'el martes', hora: 'a las 3', nombre: false }, true), null);
    assert.equal(preguntaPorLoQueFalta({ servicio: null, dia: null, hora: null, nombre: false }), '¿Qué servicio o zona te interesa, qué día y a qué hora te queda mejor y a nombre de quién la agendamos?');
    assert.equal(preguntaPorLoQueFalta({ servicio: 'x', dia: 'el martes', hora: null, nombre: true }), '¿A qué hora te queda mejor?');
    assert.equal(preguntaPorLoQueFalta({ servicio: 'x', dia: 'el martes', hora: 'a las 3', nombre: true }), null);
  });

  it('el estado sale de los turnos: desde el último que completó la agenda, lo último dicho manda', () => {
    const e = agendaDeTurnos([
      { flags: ['agenda', 'agenda_en_curso', 'agenda:dia=el jueves'] },
      { flags: ['agenda', 'agenda_en_curso', 'agenda:servicio=plan avanzado', 'agenda:dia=el martes'] },
      { flags: ['agenda_completa', 'agenda:servicio=plan premium', 'agenda:nombre'] },
    ]);
    assert.deepEqual(e, { servicio: 'plan avanzado', dia: 'el jueves', hora: null, nombre: false, enCurso: true, ofrecida: false });
    assert.equal(agendaDeTurnos([]), null);
  });
});

describe('V-08 · B-3 · agendar: pide lo que falta y, con todo, pasa a contact center', () => {
  const NO_OFRECE = /\b(lunes|martes|miércoles|jueves|viernes|sábado|domingo|\d{1,2} ?(am|pm|a\. ?m\.|p\. ?m\.)|a las \d)/i;

  it('si faltan datos, pide solo lo que falta; las respuestas intermedias no dejan otra nota', () => {
    const d = decide('el martes', IDENTIFICADA, { agenda: agenda({ servicio: 'plan avanzado' }) });
    assert.equal(d.respuesta, '¡Gracias!\n\n¿A qué hora te queda mejor?');
    assert.equal(d.escalar, false);
    assert.equal(d.marca, false);
  });

  it('con el día y la hora (AGN, criterio «solicitud de cita completa»): pasa a personas (agendar_completo), nota con servicio, día y hora y sin el nombre; al cliente, que la pasa con una asesora', () => {
    const d = decide('el martes en la tarde', IDENTIFICADA, { agenda: agenda({ servicio: 'plan avanzado' }) });
    assert.equal(d.respuesta, TEXTO_AGENDA_COMPLETA);
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.equal(d.siguiente.estado, 'escalada');
    assert.match(d.nota ?? '', /plan avanzado/);
    assert.match(d.nota ?? '', /el martes/);
    assert.match(d.nota ?? '', /en la tarde/);
    assert.doesNotMatch(d.nota ?? '', /laura|gómez|gomez/i);
    // el traspaso es interno: a ella no se le anuncia que pasa a una asesora; la cita, pendiente.
    assert.equal(d.respuesta, TEXTO_AGENDA_COMPLETA);
    assert.doesNotMatch(d.respuesta ?? '', /paso la conversaci|asesora/i);
    // la confirma una asesora (`agenda-asesora`); `agendar-asesoria`, solo con la cita confirmada por la IA.
    assert.deepEqual(etiquetasDelPaso(d.motivo, d.flags), ['agenda-asesora']);
    assert.match(notaDeEscalado(d.motivo, d.nota ?? null, d.flags), /Resumen del agente: Pidió agendar su asesoría/);
  });

  it('todo en un mensaje: pasa de una vez', () => {
    const d = decide('quiero agendar asesoría de plan premium el viernes a las 10 am a nombre de Ana Ruiz');
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.doesNotMatch(d.nota ?? '', /ana|ruiz/i);
  });

  it('riesgo vital y urgencia ganan a la agenda', () => {
    const vital = decide('ya no quiero seguir viviendo', IDENTIFICADA, { agenda: agenda({ servicio: 'plan avanzado' }) });
    assert.deepEqual([vital.escalar, vital.motivo], [true, 'riesgo_vital']);
    const urgencia = decide('no puedo respirar', IDENTIFICADA, { agenda: agenda({ servicio: 'plan avanzado', dia: 'el martes', hora: 'a las 3' }) });
    assert.deepEqual([urgencia.escalar, urgencia.motivo], [true, 'urgencia_grave']);
  });

  it('una pregunta en medio no se toma como datos; un «sí» a la oferta de agendar empieza la agenda', () => {
    const pregunta = decide('¿cuánto dura la asesoría?', IDENTIFICADA, { agenda: agenda({ servicio: 'plan avanzado' }) });
    assert.ok(!pregunta.flags.includes('agenda'), pregunta.flags.join(','));
    const si = decide('sí', IDENTIFICADA, { agenda: agenda({ enCurso: false, ofrecida: true }) });
    assert.equal(si.motivo, 'agendar');
    assert.match(si.respuesta ?? '', /qué día y a qué hora/i);
    // AGN tras la oferta, contestar con un día o una hora también la acepta.
    const dia = decide('el jueves', IDENTIFICADA, { agenda: agenda({ enCurso: false, ofrecida: true }) });
    assert.ok(dia.flags.includes('agenda'), dia.flags.join(','));
    assert.match(dia.respuesta ?? '', /a qué hora/i);
  });

  it('sin el cerebro (vuelta atrás), lo: TEXTO_AGENDAR y solo la marca', () => {
    const d = decidir('quiero agendar una asesoría', 'pending', IDENTIFICADA, contexto(), [], {});
    assert.equal(d.respuesta, TEXTO_AGENDAR);
    assert.equal(d.escalar, false);
  });
});

// ─── B-5 · ia-apagada ───────────────────────────────────────────────────────

describe('v-06 · B-5 · la etiqueta ia-apagada', () => {
  const evento = (labels: unknown) => ({
    event: 'message_created', id: 501, content: 'hola', message_type: 'incoming', private: false,
    conversation: { id: 77, status: 'pending', labels }, inbox: { id: 3 }, sender: { id: 9, name: 'Laura', type: 'contact' },
  });

  it('evento.ts lee las etiquetas de la conversación del evento (event_data_presenter.rb:11)', () => {
    const turno = (labels: unknown) => {
      const c = clasificar(evento(labels));
      assert.equal(c.tipo, 'turno');
      return c.tipo === 'turno' ? c.trabajo : null;
    };
    assert.equal(turno(['ia-apagada'])?.iaApagada, true);
    assert.equal(turno(['agendar-asesoria', ' IA-Apagada '])?.iaApagada, true);
    for (const otro of [['agendar-asesoria'], [], 'ia-apagada', null, undefined]) assert.equal(turno(otro)?.iaApagada, undefined, JSON.stringify(otro));
  });

  it('no responde ni pasa a personas ni deja nota; no necesita el contexto del CRM', () => {
    for (const t of ['hola', 'quiero agendar una asesoría', '¿cuánto cuesta la asesoría?']) {
      const d = decidir(t, 'pending', IDENTIFICADA, null, [], { cerebro: true, iaApagada: true });
      assert.deepEqual([d.respuesta, d.escalar, d.marca, d.motivo], [null, false, false, MOTIVO_IA_APAGADA], t);
    }
  });

  it('riesgo vital y urgencia pasan a una persona igual que con la pausa global (sin texto al cliente)', () => {
    const vital = decidir('me quiero quitar la vida', 'pending', IDENTIFICADA, null, [], { iaApagada: true });
    assert.deepEqual([vital.respuesta, vital.escalar, vital.motivo], [null, true, 'riesgo_vital']);
    const urgencia = decidir('no puedo respirar', 'pending', IDENTIFICADA, null, ['me pusieron servicio ayer'], { iaApagada: true });
    assert.deepEqual([urgencia.respuesta, urgencia.escalar, urgencia.motivo], [null, true, 'urgencia_grave']);
    // La nota no dice que se le mandó a urgencias: no se le respondió nada.
    const nota = notaDeEscalado(urgencia.motivo, null, urgencia.flags);
    assert.match(nota, /URGENTE/);
    assert.doesNotMatch(nota, /se le dijo/);
    assert.match(nota, /no le respondió nada/);
    assert.doesNotMatch(notaDeEscalado('urgencia_grave', null, ['urgencia_grave']), /no le respondió nada/, 'con la IA encendida, la nota de siempre');
  });

  it('en PostgreSQL de verdad: omitido con ia_apagada_chat, sin notas ni CRM; al quitarla, retoma; un riesgo vital avisa una vez', async () => {
    const { casos, llamadas } = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8401, 'aceptado', true)`);
    for (const t of ['hola', 'quiero agendar una asesoría']) {
      assert.deepEqual(await casos.procesar(trabajo('8401', t, { iaApagada: true })), { estado: 'omitido', motivo: MOTIVO_IA_APAGADA });
    }
    assert.deepEqual([llamadas.enviados.length, llamadas.notas.length, llamadas.etiquetas.length, llamadas.contextos], [0, 0, 0, 0]);
    assert.equal((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM turnos WHERE chatwoot_conversacion_id = 8401 AND estado = 'omitido' AND motivo = $1`, [MOTIVO_IA_APAGADA]))[0]?.n, 2);
    // Sin la etiqueta, retoma.
    assert.equal((await casos.procesar(trabajo('8401', 'hola'))).estado, 'enviado');
    assert.equal(llamadas.enviados.at(-1)?.texto, TEXTO_SALUDO_CORTO);
    // Con la etiqueta y riesgo vital: a personas, con su nota URGENTE (una sola).
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8402, 'aceptado', true)`);
    const enviadosAntes = llamadas.enviados.length;
    assert.equal((await casos.procesar(trabajo('8402', 'me quiero quitar la vida', { iaApagada: true }))).estado, 'escalado');
    assert.equal(llamadas.enviados.length, enviadosAntes, 'sin texto al cliente, como con la pausa');
    assert.equal(llamadas.notas.filter((n) => n.conversacion === '8402').length, 1);
    assert.match(llamadas.notas.find((n) => n.conversacion === '8402')?.texto ?? '', /URGENTE/);
    assert.deepEqual(llamadas.abiertas.filter((c) => c === '8402'), ['8402']);
  });

  it('con la IA apagada, una nota de voz no sale hacia la transcripción (el trabajo sigue sin texto)', async () => {
    const { casos, llamadas } = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8403, 'aceptado', true)`);
    const r = await casos.procesar(trabajo('8403', '', { iaApagada: true, adjunto: ['audio'], audio: { url: 'http://chatwoot/a.ogg', tipo: 'audio/ogg', bytes: 100 } }));
    assert.deepEqual(r, { estado: 'omitido', motivo: MOTIVO_IA_APAGADA });
    assert.equal(llamadas.notas.length, 0);
  });
});

// ─── B-6 · interes ──────────────────────────────────────────────────────────

describe('PIPELINE-AUTO · atributo paso_agenda en cada paso del flujo de la agenda', () => {
  const pasoFinal = (llamadas: Llamadas, conversacion: string) => llamadas.atributos.filter((a) => a.conversacion === conversacion).at(-1)?.valores['paso_agenda'];

  it('pregunta por un servicio → interes; quiere agendar → interes; solo el día → interes; con la hora (agenda completa) → datos', async () => {
    // la agenda de antes (AGENTE_AGENDA_TRASPASO=apagado); con, `datos` llega con la agenda lista (agenda-traspaso.test.ts).
    const { casos, llamadas } = montar({ agendaTraspaso: 'apagado' });
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8701, 'aceptado', true)`);
    await casos.procesar(trabajo('8701', 'quiero info del plan premium'));
    assert.equal(pasoFinal(llamadas, '8701'), 'interes');
    await casos.procesar(trabajo('8701', 'quiero agendar una asesoría de plan premium'));
    assert.equal(pasoFinal(llamadas, '8701'), 'interes');
    await casos.procesar(trabajo('8701', 'el martes'));
    assert.equal(pasoFinal(llamadas, '8701'), 'interes', 'sin la hora todavía no es día y hora');
    const t = trabajo('8701', 'en la tarde');
    assert.deepEqual(await casos.procesar(t), { estado: 'escalado', motivo: MOTIVO_AGENDA_COMPLETA });
    assert.ok((await flagsDe(t.mensajeId)).includes('agenda_completa'));
    assert.equal(pasoFinal(llamadas, '8701'), 'datos');
  });

  it('pedir reprogramar una cita que ya tiene (gestion_cita) no sube a cita (queda en lo que dijo: interes por el plan premium)', async () => {
    const { casos, llamadas } = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8703, 'aceptado', true)`);
    const t = trabajo('8703', 'tengo cita el viernes para plan premium y no puedo ir, es para reprogramar');
    await casos.procesar(t);
    assert.ok((await flagsDe(t.mensajeId)).includes('gestion_cita'), (await flagsDe(t.mensajeId)).join(','));
    assert.notEqual(pasoFinal(llamadas, '8703'), 'cita');
    assert.equal(pasoFinal(llamadas, '8703'), 'interes');
  });

  it('un saludo sin nada de la agenda no escribe paso_agenda (ni lo borra: el atributo va con merge)', async () => {
    const { casos, llamadas } = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8704, 'aceptado', true)`);
    await casos.procesar(trabajo('8704', 'hola'));
    const escritos = llamadas.atributos.filter((a) => a.conversacion === '8704');
    assert.ok(escritos.length > 0);
    assert.ok(escritos.every((a) => !('paso_agenda' in a.valores)), JSON.stringify(escritos));
  });
});

describe('V-08 · B-6 · atributo interes', () => {

  it('también cuando el turno lo redacta el modelo (el cierre del turno conserva el flag interes:)', async () => {
    const { casos, llamadas } = montar({ modo: 'produccion', modelo: 'Con gusto te cuento. ¿Te ayudo a agendar tu asesoría?' });
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8502, 'aceptado', true)`);
    const t = trabajo('8502', 'me interesa el plan trimestral');
    await casos.procesar(t);
    assert.ok((await flagsDe(t.mensajeId)).includes('interes:plan-trimestral-plan-mensual'), (await flagsDe(t.mensajeId)).join(','));
    await casos.procesar(trabajo('8502', 'mmm vale'));
    assert.equal(llamadas.atributos.at(-1)?.valores['interes'], 'plan trimestral plan mensual');
  });
});

// ─── Correcciones de A13 ──────────────────────────────────────

describe('A13 · correcciones', () => {
  it('A13b: sinSaludo quita el saludo con un nombre o «buenas tardes» detrás de la coma', () => {
    assert.equal(sinSaludo('Hola, Laura. ¿En qué te ayudo?'), '¿En qué te ayudo?');
    assert.equal(sinSaludo('Hola, buenas tardes. ¿En qué te ayudo?'), '¿En qué te ayudo?');
  });

  it('medio: sinSaludo no se come la respuesta pegada al saludo', () => {
    assert.equal(sinSaludo('Hola, sí atendemos los sábados.'), 'Sí atendemos los sábados.');
    assert.equal(sinSaludo('Hola, sí atendemos los sábados. ¿Te ayudo a agendar tu asesoría?'), 'Sí atendemos los sábados. ¿Te ayudo a agendar tu asesoría?');
    assert.equal(sinSaludo('Buenas tardes, no atendemos domingos. ¿Te sirve otro día?'), 'No atendemos domingos. ¿Te sirve otro día?');
    assert.equal(sinSaludo('Hola Laura, no es doloroso. ¿Te ayudo a agendar tu asesoría?'), 'No es doloroso. ¿Te ayudo a agendar tu asesoría?');
    // El saludo solo (o con «¿cómo estás?») se sigue quitando entero.
    assert.equal(sinSaludo('Hola, ¿cómo estás? ¿En qué te ayudo?'), '¿En qué te ayudo?');
    assert.equal(sinSaludo('¡Hola! Bienvenida a Negocio Ejemplo 🌸 Cuéntame, ¿qué te gustaría mejorar?'), 'Cuéntame, ¿qué te gustaría mejorar?');
  });

  it('bajo: con ia-apagada, una ráfaga de urgencia deja una sola nota (la conversación queda escalada)', async () => {
    const { casos, llamadas } = montar();
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8602, 'aceptado', true)`);
    assert.equal((await casos.procesar(trabajo('8602', 'no puedo respirar', { iaApagada: true }))).estado, 'escalado');
    await casos.procesar(trabajo('8602', 'no puedo respirar, ayuda', { iaApagada: true }));
    assert.equal(llamadas.notas.filter((n) => n.conversacion === '8602').length, 1);
    assert.equal(llamadas.abiertas.filter((c) => c === '8602').length, 1);
    assert.equal((await sql<{ estado: string }>(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = 8602`))[0]?.estado, 'escalada');
  });

  it('bajo: la relectura lee las etiquetas de conversations#show y, con ia-apagada, no envía', () => {
    const estado = leerEstadoConversacion({ status: 'pending', meta: {}, messages: [], labels: ['agendar-asesoria', 'ia-apagada'] });
    assert.deepEqual(estado.etiquetas, ['agendar-asesoria', 'ia-apagada']);
    assert.equal(motivoParaNoEnviar(estado, '10'), MOTIVO_IA_APAGADA);
    assert.equal(motivoParaNoEnviar({ ...estado, etiquetas: ['agendar-asesoria'] }, '10'), null);
    assert.equal(leerEstadoConversacion({ status: 'pending', meta: {} }).etiquetas, undefined, 'sin labels en la respuesta, nada');
  });

  it('bajo, de punta a punta: la macro se pone mientras el turno está en curso → no sale nada (ni respuesta ni nota)', async () => {
    let apagada = false;
    const { casos, llamadas } = montar({ etiquetasAlReleer: () => (apagada ? ['ia-apagada'] : []) });
    await sql(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (8603, 'aceptado', true)`);
    // El evento llegó sin la etiqueta; la asesora pone la macro antes de que el agente envíe.
    apagada = true;
    assert.deepEqual(await casos.procesar(trabajo('8603', 'quiero agendar una asesoría')), { estado: 'omitido', motivo: MOTIVO_IA_APAGADA });
    assert.deepEqual([llamadas.enviados.length, llamadas.notas.length], [0, 0]);
    assert.ok(!llamadas.etiquetas.some((e) => e.conversacion === '8603'), 'tampoco la marca');
    // Sin la etiqueta, el siguiente mensaje se responde.
    apagada = false;
    assert.equal((await casos.procesar(trabajo('8603', 'hola'))).estado, 'enviado');
  });
});
