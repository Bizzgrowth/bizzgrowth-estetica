/**
 * R12 · P2 (verificación en vivo R11e,: NG5A ×3 y NG5B; agrava). Lo que respondía la continuidad tras el
 * traspaso no entraba en el historial del modelo (`historial: null`): «¿y cuánto dura?» y «¿cuándo se ven los
 * resultados?» llegaban sin el plan avanzado de la pregunta anterior («Cuéntame si es un servicio en específico»), y en
 * N13 el modelo no sabía que el cupo ya estaba apartado (el turno del traspaso tampoco está en su historial).
 *  · La pregunta y la respuesta de la continuidad se guardan en el historial (lo enviado, como en `redactarYCerrar`).
 *  · La guía del turno le dice en qué quedó la cita en el traspaso de la agenda: el cupo apartado (día y hora) o ninguno.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { citaTrasTraspaso, guiaInfoTrasTraspaso } from '../src/turnos/info-tras-traspaso';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

const DOMINGO = new Date('2026-11-15T14:00:00Z');
const PERSONA = /El equipo atiende el chat el martes desde las 8:00 a\. m\./;
const DOLOR = 'El plan avanzado se hace con anestesia local: se siente algo, pero es muy tolerable.';
const DURA = 'El plan avanzado dura de 1 a 2 horas, con anestesia local.';
const RESULTADOS = 'En el plan avanzado se notan al bajar la inflamación; el resultado final, a los 3 meses.';
const SIN_SERVICIO = 'Cuéntame si es un servicio en específico y con gusto te digo.';

const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
/** Lo que el modelo ve de la conversación (sin el sistema ni el mensaje actual). */
const conversacionVista = (m: MensajeModelo[]) =>
  m
    .filter((x) => x.role !== 'system')
    .slice(0, -1)
    .map((x) => String(x.content ?? ''))
    .join('\n');
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });
/** No es informativa: la anota para el equipo y no escribe nada (como la guía se lo pide). */
const anota = (): RespuestaModelo => ({
  mensaje: {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo: 'otro', resumen: 'lo revisa la persona' }) } }],
  } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});

/** Las llamadas de la continuidad. */
const continuidad: MensajeModelo[][] = [];
/** El modelo falso: como el real, sin el servicio en la conversación no sabe de cuál se habla. */
function modelo(m: MensajeModelo[]): RespuestaModelo {
  if (!/ya la tiene una persona del equipo/.test(sistema(m))) return texto('Con gusto te ayudo.');
  continuidad.push(m);
  const u = ultimoUsuario(m);
  if (/me dijo el profesional/i.test(u)) return m.at(-1)?.role === 'tool' ? texto('') : anota();
  const servicio = /plan avanzado/i.test(u) || /plan avanzado/i.test(conversacionVista(m));
  if (/duele/i.test(u)) return texto(servicio ? DOLOR : 'Se usa anestesia local: es muy tolerable.');
  if (/cuanto dura|cuánto dura/i.test(u)) return texto(servicio ? DURA : SIN_SERVICIO);
  if (/resultados/i.test(u)) return texto(servicio ? RESULTADOS : SIN_SERVICIO);
  return texto('Con gusto te cuento.');
}

async function conversacion(traspaso: readonly string[], pasos: readonly string[]): Promise<SalidaPaso[]> {
  continuidad.length = 0;
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-11-15', 20), ahora: () => DOMINGO, diasCerrados: { '2026-11-16': 'festivo' } });
  let mm: Montaje | null = null;
  const releer = () => (mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [] } : { estado: 'pending', asignada: null, recientes: [] });
  const { salidas, m } = await correr([...traspaso.map((t) => ({ texto: t })), ...pasos.map((t) => ({ texto: t, estadoChatwoot: 'open' as const }))], {
    crmExtra: doble.crm,
    modeloCompleto: modelo,
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
    leerMensajes: async () => [],
    releer: releer as never,
    antes: (x: Montaje) => {
      mm = x;
      relojAgenda.ahora = () => DOMINGO;
      (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
    },
  });
  try {
    assert.equal(salidas[traspaso.length - 1]!.estado, 'escalado', salidas.map((s) => `${s.texto}: ${s.estado} ${s.motivo}`).join(' | '));
    return salidas.slice(traspaso.length);
  } finally {
    await m.cerrar();
  }
}

describe('R12 · P2 (NG5A): lo que responde la continuidad entra en el historial del modelo', () => {

  it('variante (NG5B): con el plan premium nombrado solo en la primera pregunta', async () => {
    const [, dura] = await conversacion(['quiero hablar con una asesora'], ['el plan premium duele mucho?', 'cuanto dura el efecto?']);
    assert.ok(leido(dura!).length > 0, 'respondió');
    assert.match(conversacionVista(continuidad[1]!), /plan premium/i);
  });

  it('negativo: lo que la continuidad no responde (el modelo no la da por informativa) no entra en el historial', async () => {
    const [, segunda] = await conversacion(['quiero hablar con una asesora'], ['tengo una duda sobre lo que me dijo el profesional la vez pasada', 'y cuanto dura?']);
    // sin «El equipo atiende el chat…».
    assert.equal(leido(segunda!), SIN_SERVICIO);
    assert.doesNotMatch(conversacionVista(continuidad.at(-1)!), /me dijo el profesional/);
  });
});

describe('R12 · P2 (N13 y C01): el modelo sabe en qué quedó la cita en el traspaso de la agenda', () => {
  it('N13: con el cupo apartado, la guía lo dice (día y hora) y que no hable de la cita', async () => {
    const [s] = await conversacion(['quiero información de rellenos para los surcos nasogenianos, quiero agendar', 'la primera'], ['¿el relleno duele?']);
    assert.ok(leido(s!).length > 0, s!.flags.join(','));
    const guia = sistema(continuidad.at(-1)!);
    assert.match(guia, /ya tiene apartado un cupo para su asesoría el martes 17 de noviembre a las 8:00 a\. m\./, guia);
    assert.match(guia, /No hables de su cita ni de sus datos/);
    // Y el servicio de la conversación, que estaba antes del traspaso.
    assert.match(conversacionVista(continuidad.at(-1)!), /rellenos/);
  });

  it('C01: tras `agendar_incompleto` sin cupo, la guía dice que no tiene ningún cupo apartado', async () => {
    const [s] = await conversacion(['quiero agendar una asesoria para plan premium', 'Ana Torres Gil', 'mmm'], ['¿el plan premium duele?']);
    assert.ok(leido(s!).length > 0, s!.flags.join(','));
    const guia = sistema(continuidad.at(-1)!);
    assert.match(guia, /no tiene ningún cupo apartado ni ninguna cita/, guia);
  });

  it('pura: el estado de la cita sale de las marcas del turno del traspaso', (t) => {
    // Reloj fijo: con el reloj real la guía dice «mañana» en vez de «el sábado 21 de noviembre».
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-16T12:00:00-05:00') });
    const apartada = ['agenda', 'agenda_completa', 'agenda_ia:apartada', 'agenda_ia:reserva=r1', 'agenda_ia:inicio=2026-11-21T09:00:00-05:00'];
    assert.deepEqual(citaTrasTraspaso('agendar_completo', apartada), { estado: 'apartada', inicio: '2026-11-21T09:00:00-05:00' });
    assert.deepEqual(citaTrasTraspaso('agendar_incompleto', ['agenda', 'agenda_traspasada', 'agenda_ia:sin_eleccion']), { estado: 'sin_cupo' });
    assert.equal(citaTrasTraspaso('pide_humano', ['pide_humano']), null);
    const g = guiaInfoTrasTraspaso('el martes desde las 8:00 a. m.', { estado: 'apartada', inicio: '2026-11-21T09:00:00-05:00' });
    assert.match(g, /el sábado 21 de noviembre a las 9:00 a\. m\./);
    assert.doesNotMatch(guiaInfoTrasTraspaso(null, null), /cupo apartado|ningún cupo/);
    // Nunca «a. m..» (P2).
    const confirmada = guiaInfoTrasTraspaso(null, { estado: 'confirmada', inicio: '2026-11-21T09:00:00-05:00' });
    assert.match(confirmada, /quedó agendada el sábado 21 de noviembre a las 9:00 a\. m\. /);
    assert.doesNotMatch(confirmada, /m\.\./);
  });
});
