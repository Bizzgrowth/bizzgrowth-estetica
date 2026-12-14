/**
 * R12 · (decidida por el equipo: opción C). Tras un traspaso, fuera de horario y sin que ninguna
 * asesora haya tomado el control, «es urgente» (sin nada del cuerpo) recibe UNA vez, al momento, cuándo le escribe una
 * persona y la pregunta «¿Me cuentas qué pasa?», con la promesa de orientarla si es de su salud o de un servicio.
 * La conversación queda con la etiqueta `pidio-urgente` y una nota privada para la asesora (sin datos personales).
 *  · Si después cuenta un síntoma o algo de un servicio que se hizo, responde la red de urgencias (F3) al momento.
 *  · Si cuenta otra cosa (cambiar la cita, un pago, sus datos), la continuidad de siempre: espera a la persona.
 *  · «¿duele?» se sigue respondiendo; nunca se repite la pregunta; con una asesora que ya tomó el control, nada.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import {
  conNotaTrasTraspaso,
  ETIQUETA_PIDIO_URGENTE,
  FLAG_URGENTE_TRAS_TRASPASO,
  NOTA_URGENTE_TRAS_TRASPASO,
  notaTrasTraspaso,
  textoUrgenteTrasTraspaso,
} from '../src/turnos/acuse-traspaso';
import { correr, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';
import { TEXTO_URGENCIAS_FUERA_DE_HORARIO } from '../src/turnos/horario';

/** Domingo, 9:00 a. m. de la ciudad del negocio: la próxima atención por chat es el martes (lunes festivo). */
const DOMINGO = new Date('2026-11-15T14:00:00Z');
const CUANDO = 'el martes desde las 8:00 a. m.';
const PRIMERO = 'quiero hablar con una asesora';
const URGENTE = 'es urgente, que me escriban ya';
// el traspaso es interno: ya no empieza por cuándo atiende el equipo («El equipo atiende el chat el
// martes desde las 8:00 a. m.»); queda la pregunta y la promesa de orientarla.
const TEXTO_C = '¿Me cuentas qué pasa? Si tiene que ver con tu salud o con un servicio que te hiciste, te oriento de una vez.';
const URGENCIAS = /acude a urgencias/;
const DOLOR = 'El plan avanzado se hace con un proceso suave: se siente algo, pero es muy tolerable.';

const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });
const anota = (): RespuestaModelo => ({
  mensaje: {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo: 'otro', resumen: 'lo revisa la persona' }) } }],
  } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});
/** El modelo falso de la continuidad: responde lo general y anota lo demás (como la guía se lo pide). */
function modelo(m: MensajeModelo[]): RespuestaModelo {
  if (!/ya la tiene una persona del equipo/.test(sistema(m))) return texto('Con gusto te ayudo.');
  if (m.at(-1)?.role === 'tool') return texto('');
  return /duele/i.test(ultimoUsuario(m)) ? texto(DOLOR) : anota();
}

const LECTURA = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' } };
async function pasos(textos: readonly string[], o: { despues?: Record<string, unknown>; primero?: string } = {}): Promise<SalidaPaso[]> {
  let mm: Montaje | null = null;
  const releer = () =>
    mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [], ...(o.despues ?? {}) } : { estado: 'pending', asignada: null, recientes: [] };
  const { salidas, m } = await correr([{ texto: o.primero ?? PRIMERO }, ...textos.map((t) => ({ texto: t, estadoChatwoot: 'open' as const }))], {
    modeloCompleto: modelo,
    extra: { ...LECTURA, infoTrasTraspaso: true },
    leerMensajes: async () => [],
    releer: releer as never,
    antes: (x: Montaje) => {
      mm = x;
      relojAgenda.ahora = () => DOMINGO;
      (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
    },
  });
  try {
    assert.equal(salidas[0]!.estado, 'escalado', salidas[0]!.flags.join(','));
    return salidas.slice(1);
  } finally {
    await m.cerrar();
  }
}

describe('R12 ·  opción C: los textos y la nota', () => {
  it('el texto: la pregunta y la promesa (sin cuándo), sin «a. m..» ni el 123', () => {
    const t = textoUrgenteTrasTraspaso(CUANDO);
    assert.equal(t, TEXTO_C);
    assert.doesNotMatch(t, /m\.\./);
    assert.doesNotMatch(t, /123/);
    // Con «hoy» o «mañana» (el formato de `cuandoEscribeUnaPersona`):, tampoco dice cuándo.
    assert.equal(textoUrgenteTrasTraspaso('mañana desde las 8:00 a. m.'), TEXTO_C);
    assert.doesNotMatch(textoUrgenteTrasTraspaso('mañana desde las 8:00 a. m.'), /El equipo atiende el chat/);
  });

  it('la nota para la asesora: qué pidió y qué respondió el agente, sin datos personales', () => {
    assert.equal(conNotaTrasTraspaso([FLAG_URGENTE_TRAS_TRASPASO]), true);
    const nota = notaTrasTraspaso([FLAG_URGENTE_TRAS_TRASPASO]) ?? '';
    assert.equal(nota, NOTA_URGENTE_TRAS_TRASPASO);
    assert.match(nota, /pidió atención urgente fuera de horario/);
    assert.match(nota, /¿Me cuentas qué pasa\?/);
    assert.equal(ETIQUETA_PIDIO_URGENTE, 'pidio-urgente');
  });
});

describe('R12 ·  opción C en la conversación (fuera de horario, tras el traspaso)', () => {
  it('«es urgente»: el texto una vez, al momento, con la etiqueta `pidio-urgente` y la nota; sin reasignar ni reabrir', async () => {
    const [s] = await pasos([URGENTE]);
    assert.equal(leido(s!), TEXTO_C, s!.flags.join(','));
    assert.ok(s!.flags.includes(FLAG_URGENTE_TRAS_TRASPASO), s!.flags.join(','));
    assert.deepEqual(s!.notas, [NOTA_URGENTE_TRAS_TRASPASO]);
    assert.ok(s!.etiquetas.flat().includes('pidio-urgente'), JSON.stringify(s!.etiquetas));
    assert.deepEqual([s!.equipo.length, s!.abrir], [0, 0]);
  });

  for (const sintoma of ['se me hinchó la boca', 'me duele mucho desde el servicio']) {
    it(`después cuenta un síntoma («${sintoma}»): la red de urgencias (F3) al momento, no el silencio`, async () => {
      const [a, b] = await pasos([URGENTE, sintoma]);
      assert.equal(leido(a!), TEXTO_C);
      assert.match(leido(b!), URGENCIAS, `${leido(b!)} | ${b!.flags.join(',')}`);
      // la línea larga de urgencias, sin cuándo atiende el equipo.
      assert.ok(leido(b!).includes(TEXTO_URGENCIAS_FUERA_DE_HORARIO), leido(b!));
      assert.doesNotMatch(leido(b!), /el martes desde las 8:00 a\. m\./);
      assert.ok(b!.flags.includes('urgencias_tras_traspaso'), b!.flags.join(','));
      assert.equal(b!.notas.length, 1);
    });
  }

  for (const servicio of ['tengo la cara rara desde el plan premium', 'es por lo del servicio que me hice ayer']) {
    it(`después cuenta algo de un servicio que se hizo («${servicio}»): también la red de urgencias`, async () => {
      const [, b] = await pasos([URGENTE, servicio]);
      assert.match(leido(b!), URGENCIAS, `${leido(b!)} | ${b!.flags.join(',')}`);
      assert.ok(b!.flags.includes('urgencias_tras_traspaso'), b!.flags.join(','));
    });
  }

  it('negativo: lo del servicio sin haber pedido urgencia no recibe la línea de urgencias', async () => {
    const [s] = await pasos(['tengo la cara rara desde el plan premium']);
    assert.doesNotMatch(leido(s!), URGENCIAS);
  });

  it('el síntoma propio sin «es urgente» sigue yendo a urgencias (F3)', async () => {
    const [s] = await pasos(['se me hinchó la boca']);
    assert.match(leido(s!), URGENCIAS);
  });

  it('«¿duele?» se sigue respondiendo después de la pregunta', async () => {
    const [a, b] = await pasos([URGENTE, '¿el servicio de plan avanzado duele?']);
    assert.equal(leido(a!), TEXTO_C);
    assert.ok(leido(b!).startsWith(DOLOR), `${leido(b!)} | ${b!.flags.join(',')}`);
    assert.doesNotMatch(leido(b!), /¿Me cuentas qué pasa\?/);
  });

  it('cuenta otra cosa: cambiar la cita, un pago o sus datos esperan a la persona (sin repetir la pregunta)', async () => {
    const [a, cita, pago, datos] = await pasos([URGENTE, 'necesito cambiar la cita que tengo', 'ya pagué la asesoría, te envío el comprobante', 'me llamo Ana Pérez Ruiz, cédula 1000000001, tengo 34 años']);
    assert.equal(leido(a!), TEXTO_C);
    assert.equal(leido(cita!), '', cita!.flags.join(','));
    assert.equal(leido(pago!), '', pago!.flags.join(','));
    assert.ok(pago!.notas.some((n) => /pago/.test(n)), JSON.stringify(pago!.notas));
    assert.equal(leido(datos!), '', datos!.flags.join(','));
    for (const s of [cita!, pago!, datos!]) assert.doesNotMatch(leido(s), URGENCIAS);
  });

  it('nunca se repite: un segundo «es urgente» ya no recibe nada', async () => {
    const [a, b, c] = await pasos([URGENTE, 'es urgente por favor', 'necesito que me escriban ya']);
    assert.equal(leido(a!), TEXTO_C);
    assert.equal(leido(b!), '');
    assert.equal(leido(c!), '');
    assert.equal(b!.notas.length + c!.notas.length, 0);
  });

  it('negativo: una asesora ya tomó el control: nada (ni texto, ni nota, ni etiqueta)', async () => {
    const escribio = { recientes: [{ id: '80000', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '5' }] };
    const [s] = await pasos([URGENTE], { despues: escribio });
    assert.equal(leido(s!), '');
    assert.deepEqual([s!.notas, s!.etiquetas.flat().includes('pidio-urgente')], [[], false]);
  });
});
