/**
 * R3 (hallazgos de -r1/flujo.md que no cubrió -B): F-12 (el [NOMBRE] de «soy laura» sin
 * instrucción), F-13 (la exigencia del precio: repite el valor ante una objeción y no ve «¿y el valor?»), F-15 (la
 * referencia del motor arrastra la oferta de agendar), F-16 («no saludes» frente a «saluda»), F-18 («te llama la
 * atención» tomado como una llamada), F-21 (la seudonimización borra servicios, valores y fechas de la agenda) y
 * F-24 (con la Agenda de la IA, la cita inventada recibía «el equipo te la confirma»). Todos con el validador APAGADO
 * (por defecto). Sin red: un modelo falso que sigue un guion. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import {
  AgenteLlm,
  correccionDelSistema,
  esObjecionDelPrecio,
  instrucciones,
  preguntaElValor,
  sinPromesaDeContacto,
  TEXTO_NOMBRE_SIN_VALOR,
  type PeticionRedaccion,
  type Redaccion,
} from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { esDelCatalogo, seudonimizar } from '../src/llm/seudonimizar';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import { guiaParaElModelo, referenciaDelTurno, type Decision } from '../src/turnos/decidir';
import { redisEnMemoria, validarSecuencia } from './apoyo';

Logger.overrideLogger(false);

const ASESORIA = 300_000;

function contexto(nombre: string | null = null): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000bb', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: 'Soy el asistente virtual.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: 950_000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const texto = (contenido: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: contenido }, tokensEntrada: 100, tokensSalida: 20, finishReason: 'stop' });

/** El agente con un modelo falso que sigue `guion` (validador apagado) y guarda lo que recibió. */
function banco(guion: RespuestaModelo[]) {
  const llamadas: MensajeModelo[][] = [];
  const modelo: PuertoModelo = {
    async completar(mensajes) {
      llamadas.push(structuredClone(mensajes));
      validarSecuencia(mensajes);
      const paso = guion.shift();
      if (!paso) throw new Error('el guion del modelo se agotó');
      return paso;
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-11-14' }], rowCount: 1 };
      if (sql.includes('UPDATE consumo_llm')) return { rows: [], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      if (sql.includes('jsonb_array_elements_text')) return { rows: [], rowCount: 0 };
      throw new Error(`SQL no esperado: ${sql.slice(0, 60)}`);
    },
  } as unknown as BaseDatos;
  const configuracion = {
    llm: { modo: 'pruebas', inboxesPrueba: ['9'], url: 'http://llm-gateway:4000', clave: 'sk-prueba', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 20 },
  } as unknown as Configuracion;
  const conocimiento = { async buscar() { return []; } } as unknown as Conocimiento;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
  agente.modoValidador = 'apagado';
  return { agente, llamadas, historial };
}

const RESPALDO = 'Texto del motor de reglas.';
const peticion = (cambios: Partial<PeticionRedaccion> = {}): PeticionRedaccion => ({
  conversacionId: '501',
  texto: '¿Qué es el plan premium?',
  contexto: contexto(),
  respaldo: RESPALDO,
  ...cambios,
});
const sistemaDe = (mensajes: MensajeModelo[] | undefined) => String(mensajes?.find((m) => m.role === 'system')?.content ?? '');
const ultimoUsuario = (mensajes: MensajeModelo[] | undefined) => String([...(mensajes ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '');

describe('R3 · F-21: la seudonimización no borra lo que es del negocio (y sigue tapando lo del cliente)', () => {

  it('un valor en pesos no pasa a [DOCUMENTO] ni a [TELEFONO]', () => {
    assert.equal(seudonimizar('me cotizaron $1.500.000 por los hilos', []).texto, 'me cotizaron $1.500.000 por los hilos');
    assert.equal(seudonimizar('en otro lado me dijeron 1.500.000 pesos', []).texto, 'en otro lado me dijeron 1.500.000 pesos');
    assert.equal(seudonimizar('tengo un presupuesto de $ 800000', []).texto, 'tengo un presupuesto de $ 800000');
  });

  it('la fecha de la agenda tras el día de la semana va en claro solo en el mensaje del turno (fechasDeAgenda)', () => {
    assert.equal(seudonimizar('el martes 17 de noviembre a las 9 me sirve', [], { fechasDeAgenda: true }).texto, 'el martes 17 de noviembre a las 9 me sirve');
    // Sin la opción (lo importado de Chatwoot, la voz), como siempre.
    assert.match(seudonimizar('el martes 17 de noviembre a las 9 me sirve', []).texto, /el martes \[FECHA\]/);
  });

  it('privacidad intacta: nombres, documento, teléfono, correo, dirección y fecha de nacimiento siguen tapados', () => {
    const op = { fechasDeAgenda: true };
    assert.equal(seudonimizar('Camila Rodríguez, el sábado', [], op).texto, '[NOMBRE], el sábado');
    // «rico» está en «Plan especial en plan base», pero «Laura Rico» no es un servicio.
    assert.equal(seudonimizar('Laura Rico el martes', [], op).texto, '[NOMBRE] el martes');
    assert.equal(seudonimizar('es para camila torres', [], op).texto, 'es para [NOMBRE]');
    assert.equal(seudonimizar('me llamo Laura', [], op).texto, 'me llamo [NOMBRE]');
    assert.equal(seudonimizar('mi cc es 52.345.678', [], op).texto, 'mi cc es [DOCUMENTO]');
    assert.equal(seudonimizar('mi cédula 1000000001', [], op).texto, 'mi cédula [DOCUMENTO]');
    assert.equal(seudonimizar('mi cel 3001234567', [], op).texto, 'mi cel [TELEFONO]');
    assert.equal(seudonimizar('escríbeme a laura.gomez@correo.com', [], op).texto, 'escríbeme a [CORREO]');
    assert.equal(seudonimizar('vivo en Chía', [], op).texto, 'vivo en [DIRECCION]');
    // Una fecha de nacimiento sigue tapada aunque vaya tras un día de la semana, y una con año, siempre.
    assert.equal(seudonimizar('nací el martes 17 de noviembre', [], op).texto, 'nací el martes [FECHA]');
    assert.equal(seudonimizar('nací el 3 de mayo', [], op).texto, 'nací el [FECHA]');
    assert.match(seudonimizar('el martes 15 de marzo de 1990', [], op).texto, /\[FECHA\]/);
    // Un nombre de pila corriente nunca es «del catálogo».
    for (const n of ['Laura', 'Camila', 'María', 'Ana', 'Luz', 'Rosa', 'Elena', 'Valentina', 'Sofía', 'Mercedes', 'Pilar']) assert.equal(esDelCatalogo(n), false, n);
  });

  it('en redactar: el modelo recibe el servicio y la fecha de la agenda; la cédula, no', async () => {
    const { agente, llamadas } = banco([texto('Perfecto 🌸 El plan especial en plan base se obtiene de tu propia sangre. ¿Te cuento cómo es la asesoría?')]);
    await agente.redactar(peticion({ texto: 'el martes 17 de noviembre a las 9 me sirve, y el Plan especial qué es? mi cc 52.345.678' }));
    const u = ultimoUsuario(llamadas[0]);
    assert.match(u, /martes 17 de noviembre/);
    assert.match(u, /Plan especial/);
    assert.doesNotMatch(u, /52\.345\.678/);
    assert.match(u, /\[DOCUMENTO\]/);
  });
});

describe('R3 · F-18: «te llama la atención» no es una promesa de llamada', () => {
  const r = (t: string): Redaccion => ({ texto: t, escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: [], llamadas: 1, historial: null });
  it('la frase se queda; una llamada de verdad se sigue quitando', () => {
    const atencion = '¡Qué bien que te llama la atención el plan premium! 🌸 Sirve para suavizar las líneas de expresión. ¿Qué zona te gustaría trabajar?';
    assert.equal(sinPromesaDeContacto({ traspaso: false, respaldo: RESPALDO }, r(atencion)).texto, atencion);
    assert.equal(sinPromesaDeContacto({ traspaso: false, respaldo: RESPALDO }, r('Me alegra que te llamen mucho la atención los servicios.')).flags.length, 0);
    const llamada = sinPromesaDeContacto({ traspaso: false, respaldo: RESPALDO }, r('Claro que sí. Una asesora te llama mañana para coordinar.'));
    assert.ok(llamada.flags.includes('llm_promesa_contacto_quitada'));
    assert.doesNotMatch(llamada.texto, /te llama/);
  });
});

describe('R3 · F-15: la referencia del motor no arrastra la oferta de agendar que ya se hizo', () => {
  const decision = (respuesta: string, flags: string[] = ['servicio']): Decision => ({
    respuesta,
    escalar: false,
    marca: false,
    motivo: null,
    flags,
    consentimiento: null,
    marcarReferente: false,
    siguiente: { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' },
  });
  const INFO = 'El plan premium suaviza las líneas de expresión del tercio superior.';
  const OFERTA = '¿Quieres que te ayude a agendar tu asesoría?';
  it('con una oferta en los últimos mensajes enviados, la de la referencia no va; las demás preguntas sí', () => {
    const enviados = ['Claro 🌸 La asesoría la hace un profesional. ¿Te gustaría agendar tu asesoría?'];
    const r = referenciaDelTurno(decision(`${INFO} ${OFERTA}`), false, enviados);
    assert.equal(r.texto, INFO);
    // La traza `ref_ya_enviada:` cuenta solo lo ya enviado; la oferta quitada va aparte.
    assert.deepEqual(r, { texto: INFO, quitadas: 0, ofertaQuitada: true });
    // Sin oferta reciente, la pregunta va (las preguntas se conservan).
    assert.ok(referenciaDelTurno(decision(`${INFO} ${OFERTA}`), false, ['Claro 🌸 El plan premium dura unos meses.']).texto.includes(OFERTA));
    // Una oferta vieja (más de OFERTA_RECIENTE mensajes atrás) tampoco cuenta.
    assert.ok(referenciaDelTurno(decision(`${INFO} ${OFERTA}`), false, [...enviados, 'Uno.', 'Dos.', 'Tres.']).texto.includes(OFERTA));
    // La pregunta que no es una oferta se conserva aunque ya se haya hecho.
    assert.ok(referenciaDelTurno(decision(`${INFO} ¿Qué zona te gustaría tratar?`), false, ['¿Qué zona te gustaría tratar? ¿Te gustaría agendar tu asesoría?']).texto.includes('¿Qué zona te gustaría tratar?'));
    // En un paso de la agenda, entera.
    assert.ok(referenciaDelTurno(decision(`${INFO} ${OFERTA}`, ['agenda']), false, enviados).texto.includes(OFERTA));
  });
});

describe('R3 · F-16: una sola orden de saludo (la regla 1 y la guía del primer mensaje no se contradicen)', () => {
  it('la regla 1 ya no dice que el saludo lo pone el sistema: saluda solo cuando la guía lo pide', () => {
    const regla1 = instrucciones(contexto(), []).split('\n').find((l) => l.startsWith('1. ')) ?? '';
    assert.doesNotMatch(regla1, /lo pone el sistema/);
    assert.match(regla1, /Saluda solo cuando la GUÍA DEL TURNO te lo pida/);
    assert.match(regla1, /no te presentes ni vuelvas a saludar/);
    const decision: Decision = {
      respuesta: 'Hola, bienvenida.',
      escalar: false,
      marca: false,
      motivo: null,
      flags: ['primer_paso'],
      consentimiento: null,
      marcarReferente: false,
      siguiente: { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' },
    };
    // La guía del primer mensaje es la que pide saludar.
    assert.match(guiaParaElModelo(decision, true), /saluda en una frase corta/);
  });
});

describe('R3 · F-12: el [NOMBRE] de «soy laura» llega con su instrucción y no queda en el historial', () => {
  it('sin nombre que restaurar: el modelo sabe qué es la marca y lo enviado y el historial no la llevan', async () => {
    const { agente, llamadas } = banco([texto('Encantada, [NOMBRE] 🌸 Con gusto te cuento del plan premium. ¿Qué zona te gustaría trabajar?')]);
    const r = await agente.redactar(peticion({ conversacionId: '502', texto: 'soy laura, quiero info del plan premium' }));
    const sistema = sistemaDe(llamadas[0]);
    assert.ok(sistema.includes(TEXTO_NOMBRE_SIN_VALOR), sistema.slice(-400));
    // Privacidad: el nombre no salió hacia el modelo.
    assert.doesNotMatch(ultimoUsuario(llamadas[0]), /laura/i);
    assert.doesNotMatch(r.texto, /\[NOMBRE\]|laura/i);
    const asistente = r.historial?.find((e) => e.rol === 'assistant')?.texto ?? '';
    assert.ok(asistente.startsWith('Encantada'), asistente);
    assert.doesNotMatch(asistente, /\[NOMBRE\]/);
    assert.doesNotMatch(JSON.stringify(r.historial), /laura/i);
  });
  it('con un nombre conocido («me llamo Laura»), la instrucción de siempre y el [NOMBRE] se conserva en el historial', async () => {
    const { agente, llamadas } = banco([texto('Encantada, [NOMBRE] 🌸 Con gusto te cuento del plan premium.')]);
    const r = await agente.redactar(peticion({ conversacionId: '503', texto: 'me llamo Laura, quiero info del plan premium' }));
    assert.ok(!sistemaDe(llamadas[0]).includes(TEXTO_NOMBRE_SIN_VALOR));
    assert.match(r.texto, /Laura/);
    assert.match(r.historial?.find((e) => e.rol === 'assistant')?.texto ?? '', /\[NOMBRE\]/);
  });
});

describe('R3 · F-13: la exigencia del precio', () => {
  const CON_PRECIO = 'El valor de cada servicio depende de tu asesoría. La asesoría cuesta $300.000 y se abona al servicio bajo términos y condiciones. ¿Qué zona te interesa?';
  it('puras: «¿y el valor?» pide el precio; una objeción o un agradecimiento sin pregunta, no', () => {
    for (const t of ['¿y el valor?', 'y el valor', '¿me pasas los valores?', '¿y cuánto sale?', '¿cuál es el costo?']) assert.equal(preguntaElValor(t), true, t);
    for (const t of ['¿cuánto dura?', 'quiero agendar la asesoría', 'ok gracias']) assert.equal(preguntaElValor(t), false, t);
    for (const t of ['uy, es muy costoso', 'está caro, lo voy a pensar', 'ok, gracias por el precio']) assert.equal(esObjecionDelPrecio(t), true, t);
    for (const t of ['está caro, ¿hay descuento?', 'gracias, ¿y cuánto cuesta el plan premium?', 'Estoy cotizando, me interesa saber cuánto me saldría todo', 'es muy costoso, cuánto vale la asesoría']) assert.equal(esObjecionDelPrecio(t), false, t);
  });

  it('«¿y el valor?» (sin la marca de precio del motor) exige el valor de la asesoría', async () => {
    const { agente, llamadas } = banco([texto('Depende de la zona y del producto que necesites 🌸 ¿Qué zona te interesa?'), texto(CON_PRECIO)]);
    const r = await agente.redactar(peticion({ conversacionId: '504', texto: '¿y el valor?' }));
    assert.equal(llamadas.length, 2);
    assert.ok(r.flags.includes('llm_corregido_precio_sin_asesoria'), r.flags.join(','));
    assert.match(r.texto, /300\.000/);
  });

  it('con el valor ya enviado, una objeción («es muy costoso») no obliga a repetirlo', async () => {
    const OBJECION = 'Te entiendo 🌸 Cuando quieras, te ayudo a buscar un espacio para tu asesoría.';
    const { agente, llamadas } = banco([texto(CON_PRECIO), texto(OBJECION)]);
    const r1 = await agente.redactar(peticion({ conversacionId: '505', texto: '¿Cuánto cuesta el plan premium?', pidePrecio: true }));
    assert.match(r1.texto, /300\.000/);
    await agente.recordar('505', 'm1', r1.historial ?? []);
    const r2 = await agente.redactar(peticion({ conversacionId: '505', texto: 'uy, es muy costoso', pidePrecio: true }));
    assert.equal(llamadas.length, 2, 'una sola llamada en el segundo turno');
    assert.ok(!r2.flags.some((f) => f.includes('precio_sin_asesoria')), r2.flags.join(','));
    assert.equal(r2.texto, OBJECION);
  });
});

describe('R3 · F-24: con la Agenda de la IA, la cita inventada no promete que «el equipo te la confirma»', () => {
  const INVENTA = '¡Listo! Tu asesoría quedó agendada para el martes a las 9:00 a. m. 🌸';
  it('sale el texto del motor (coherente con el estado), no TEXTO_CITA; la corrección no dice que una asesora la confirma', async () => {
    const { agente, llamadas } = banco([texto(INVENTA), texto(INVENTA)]);
    const r = await agente.redactar(peticion({ conversacionId: '506', texto: 'quiero el martes a las 9', agendaIaActiva: true, agendaIaConfirma: true, respaldo: 'Tengo estos espacios para tu asesoría: martes 9:00 a. m. ¿Cuál prefieres?' }));
    assert.ok(r.flags.includes('llm_rechazado_cita_inventada'), r.flags.join(','));
    assert.doesNotMatch(r.texto, /el equipo te la confirma/);
    assert.match(r.texto, /Tengo estos espacios/);
    const correccion = String(llamadas[1]?.at(-1)?.content ?? '');
    assert.match(correccion, /Revisión automática/);
    assert.doesNotMatch(correccion, /una asesora la confirma/);
    // P1: sin la Agenda de la IA (o con una asesora que confirma), tampoco le dicta «una asesora la confirma» (el
    // modelo lo repetía como hecho delante de los cupos): no habla del estado de la cita.
    assert.match(correccionDelSistema('cita_inventada'), /ni hables del estado de su cita/);
    assert.doesNotMatch(correccionDelSistema('cita_inventada', ASESORIA, { iaConfirma: false }), /una asesora la confirma/);
  });
});
