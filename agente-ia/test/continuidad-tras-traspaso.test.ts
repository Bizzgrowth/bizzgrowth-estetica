/**
 * continuidad tras el traspaso (verificación en vivo , NG4, conv. 627:
 * tras el traspaso, fuera de horario y con `AGENTE_INFO_TRAS_TRASPASO` encendido, «¿el servicio de plan avanzado duele?»
 * quedaba sin respuesta hasta el martes. Causa: lo informativo tras el traspaso solo eran cinco temas fijos de catálogo
 * (`temaInformativo`: el valor y el abono de la asesoría, la dirección y el horario, el parqueadero y los pagos); una
 * pregunta general sobre un servicio no era ninguno y el turno se omitía. Ahora, si el mensaje no es de lo que espera a
 * la persona (la clasificación de siempre: salud propia, agenda, precio, pago, queja, menor, sus datos…) ni una cortesía,
 * lo responde el modelo con lo publicado y decide él si es informativo (si no, lo anota y no se envía nada). El síntoma
 * propio sigue por la red de urgencias (F3). Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FLAG_INFO_TRAS_TRASPASO, preguntaParaElModeloTrasTraspaso } from '../src/turnos/info-tras-traspaso';
import { correr, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

/** Domingo, 9:00 a. m. de la ciudad del negocio: la próxima atención por chat es el martes (lunes festivo). */
const DOMINGO = new Date('2026-11-15T14:00:00Z');
const PRIMERO = 'quiero hablar con una asesora';
const PERSONA = /El equipo atiende el chat el martes desde las 8:00 a\. m\./;

const DOLOR = 'Se usa un proceso suave o tópica: se siente algo, pero es muy tolerable.';
const RESULTADOS = 'Depende del servicio: el profesional te explica en la asesoría cuándo se empiezan a ver los resultados en tu caso.';
const DURA = 'La duración depende del servicio; el profesional te la indica en la asesoría.';

const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });
const anota = (motivo: string): RespuestaModelo => ({
  mensaje: {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo, resumen: 'lo revisa la persona' }) } }],
  } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});

/** El modelo falso: tras el traspaso responde lo publicado (y a veces cierra ofreciendo agendar); lo personal, lo anota. */
const guias: string[] = [];
function modelo(m: MensajeModelo[]): RespuestaModelo {
  const s = sistema(m);
  const u = ultimoUsuario(m);
  if (!/ya la tiene una persona del equipo/.test(s)) return texto('Con gusto te cuento.');
  guias.push(s);
  if (/me dijo el profesional/i.test(u)) return m.at(-1)?.role === 'tool' ? texto('') : anota('otro');
  if (/duele|doloros/i.test(u)) return texto(`${DOLOR} ¿Te ayudo a agendar tu asesoría?`);
  if (/resultados/i.test(u)) return texto(RESULTADOS);
  if (/cuanto dura|cuánto dura/i.test(u)) return texto(DURA);
  return texto('Con gusto te cuento.');
}

describe('continuidad: qué se le pasa al modelo tras el traspaso (preguntaParaElModeloTrasTraspaso, pura)', () => {
  it('una pregunta general sobre un servicio va al modelo (con faltas y sin tildes)', () => {
    for (const t of ['¿el servicio de plan avanzado duele?', '¿duele?', 'duele?', '¿cuánto dura?', 'cuanto dura la recuperacion del plan avanzado', '¿cuándo se ven los resultados?', '¿es doloroso el plan de cuidado?', 'que es el fixer']) {
      assert.equal(preguntaParaElModeloTrasTraspaso(t), true, t);
    }
  });
});

describe('continuidad en la conversación: tras el traspaso, fuera de horario', () => {
  const LECTURA = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' } };
  type Opciones = NonNullable<Parameters<typeof correr>[1]>;
  const opciones = (o: { info?: boolean; despues?: Record<string, unknown> } = {}): Opciones => {
    let mm: Montaje | null = null;
    const releer = () =>
      mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [], ...(o.despues ?? {}) } : { estado: 'pending', asignada: null, recientes: [] };
    return {
      extra: { ...LECTURA, infoTrasTraspaso: o.info ?? true },
      leerMensajes: async () => [],
      releer: releer as never,
      modeloCompleto: modelo,
      antes: async (x: Montaje) => {
        mm = x;
        relojAgenda.ahora = () => DOMINGO;
        // La ventana de 24 h de WhatsApp se mide con el reloj del turno (los mensajes de la prueba son de INICIO_MS).
        (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
      },
    };
  };
  const pasos = async (textos: readonly string[], o: Parameters<typeof opciones>[0] = {}): Promise<SalidaPaso[]> => {
    const { salidas, m } = await correr([{ texto: PRIMERO }, ...textos.map((t) => ({ texto: t, estadoChatwoot: 'open' as const }))], opciones(o));
    try {
      assert.equal(salidas[0]!.estado, 'escalado', salidas[0]!.flags.join(','));
      return salidas.slice(1);
    } finally {
      await m.cerrar();
    }
  };

  it('NG4 T2: «¿el servicio de plan avanzado duele?» recibe lo publicado, sin anunciar cuándo escribe una persona ni ofrecer agendar', async () => {
    guias.length = 0;
    const [s] = await pasos(['¿el servicio de plan avanzado duele?']);
    assert.ok(leido(s!).startsWith(DOLOR), `${leido(s!)} | ${s!.flags.join(',')}`);
    // el traspaso es interno: lo publicado, sin decirle cuándo atiende el equipo.
    assert.doesNotMatch(leido(s!), PERSONA);
    assert.doesNotMatch(leido(s!), /agendar|\?/u, leido(s!));
    assert.ok(s!.flags.includes(FLAG_INFO_TRAS_TRASPASO) && s!.flags.includes('info:modelo'), s!.flags.join(','));
    assert.deepEqual([s!.notas, s!.equipo.length, s!.abrir], [[], 0, 0]);
    // El modelo supo que la conversación es de las personas y que no se agenda.
    assert.match(guias.at(-1)!, /No ofrezcas agendar/);
  });

  it('variantes: «¿cuándo se ven los resultados?» y «¿cuánto dura?»', async () => {
    const [a, b] = await pasos(['¿cuándo se ven los resultados?', '¿cuánto dura?']);
    assert.ok(leido(a!).startsWith(RESULTADOS), leido(a!));
    assert.doesNotMatch(leido(a!), PERSONA);
    assert.ok(leido(b!).startsWith(DURA), leido(b!));
  });

  it('negativo: un síntoma propio sigue por la red de urgencias (F3), no por lo informativo', async () => {
    const [s] = await pasos(['me duele mucho la cara desde el plan de cuidado']);
    assert.match(leido(s!), /acude a urgencias/);
    assert.ok(!s!.flags.includes(FLAG_INFO_TRAS_TRASPASO), s!.flags.join(','));
  });

  it('negativo: si el modelo decide que no es informativo (lo anota), no se envía nada', async () => {
    const [s] = await pasos(['tengo una duda sobre lo que me dijo el profesional la vez pasada']);
    assert.equal(leido(s!), '');
    assert.ok(s!.modelo, 'lo decidió el modelo');
  });

  it('negativo: una cortesía no llega al modelo', async () => {
    const [s] = await pasos(['ok gracias']);
    assert.equal(leido(s!), '');
    assert.equal(s!.modelo, false);
  });

  it('negativo: con la continuidad apagada, nada (ni el modelo)', async () => {
    const [s] = await pasos(['¿el servicio de plan avanzado duele?'], { info: false });
    assert.equal(leido(s!), '');
    assert.equal(s!.modelo, false);
  });

  it('negativo: una asesora ya le escribió: calla', async () => {
    const escribio = { recientes: [{ id: '80000', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '5' }] };
    const [s] = await pasos(['¿el servicio de plan avanzado duele?'], { despues: escribio });
    assert.equal(leido(s!), '');
  });
});
