/**
 * (producción, línea 304 = bandeja 6; agente `63e328a7`, AGENTE_CEREBRO=herramientas, ráfaga 8 s y tope
 * 15 s): bajo la carga de la pauta la IA mandó respuestas dobles o contradictorias en la misma conversación. Medido en la base
 * del agente y en Chatwoot (solo lectura): ningún par de turnos de la misma conversación se solapó en el tiempo (0 desde el
 * ); los dobles salieron de turnos SEGUIDOS. Lo que se reproduce aquí, de punta a punta (CasosTurno sobre PGlite) o con
 * la herramienta, todo sintético:
 *
 *  1. Conversación 3654: el mensaje que el cerebro absorbió mientras redactaba (`cerebro:mensajes_nuevos`) quedaba en la
 *     ráfaga en espera; el siguiente mensaje se unía a él, la ráfaga se disparaba por el tope contado desde el ya respondido y
 *     su texto se respondía otra vez.
 *  2. Dos turnos de la misma conversación a la vez: uno que respondió el motor (sin el modelo) mientras se envía y el
 *     siguiente mensaje. Antes el segundo no esperaba; ahora espera (sin gastar intentos) a que salga el primero.
 *  3. Conversación 3654, las fechas: «vuelvo el 20 de diciembre» → ver_horarios con `desde`; nunca un cupo anterior, y si la
 *     agenda aún no está abierta hasta ahí, lo dice (no «sí hay» y «no hay» a la vez).
 *  4. Conversación 3655: dos «Gracias» seguidos y dos veces el mismo «Con gusto 😊 Que estés muy bien.».
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { EsperarTurno } from '../src/nucleo/colas';
import { cierreSinRepetir, FLAG_CIERRE_NO_REPETIDO, FLAG_CIERRE_YA_DICHO } from '../src/turnos/sin-repetir';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import { redisEnMemoria } from './apoyo';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';
import { dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { CONVERSACION_NUEVA, horaDelPaso, INICIO_MS, montar, webhook, type Montaje } from './e-buf-escenario';

/** Producción: AGENTE_RAFAGA_ESPERA_S=8 y AGENTE_RAFAGA_TOPE_S=15. */
const ESPERA_PRODUCCION = { rafaga: { esperaMs: 8_000, topeMs: 15_000 } };

const sql = async (m: Montaje, texto: string, parametros: unknown[] = []) =>
  (await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(texto, parametros)).rows;

/** Procesa un trabajo como la cola: si pide esperar (silencio de la ráfaga o un turno anterior), lo dice. */
async function procesar(m: Montaje, t: Parameters<Montaje['casos']['procesar']>[0]): Promise<{ esperar: true } | { estado: string; motivo: string | null }> {
  try {
    const r = await m.casos.procesar(t);
    return { estado: r.estado, motivo: r.motivo ?? null };
  } catch (error) {
    if (error instanceof EsperarTurno) return { esperar: true };
    throw error;
  }
}

const fin = (t: string): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion' }));
const contenido = (x: MensajeModelo) => String(x.content ?? '');
const ultimoDeElla = (m: readonly MensajeModelo[]) => contenido([...m].reverse().find((x) => x.role === 'user') ?? ({ content: '' } as MensajeModelo));

const TEXTO_A = 'Disculpe, sería para diciembre por favor';
const TEXTO_B = 'Este mes no estoy en el país';
const TEXTO_C = 'Después de eso, el 20';
const RESPUESTA_AB = 'Entiendo, no hay problema. Cuando estés de vuelta miramos las fechas.';
const RESPUESTA_C = 'Perfecto, desde el 20 de diciembre entonces.';

describe('conversación 3654: lo absorbido mientras redactaba no se responde otra vez', () => {
  it('A se dispara; B llega mientras el cerebro redacta y lo absorbe; C responde SOLO a C, con la respuesta a A y B en el historial', async () => {
    const conversacionId = '9281';
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
    const m = await montar('produccion', { crmExtra: doble.crm, extra: { ...ESPERA_PRODUCCION, agendaIaConfirma: 'apagado' } });
    let ahora = horaDelPaso({ conversacion: conversacionId, enS: 0 });
    (m.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => ahora;
    const tA = m.trabajo({ conversacion: conversacionId, texto: TEXTO_A, enS: 0 }, '70001');
    const tB = m.trabajo({ conversacion: conversacionId, texto: TEXTO_B, enS: 9 }, '70002');
    const tC = m.trabajo({ conversacion: conversacionId, texto: TEXTO_C, enS: 20 }, '70004');
    const peticiones: MensajeModelo[][] = [];
    let bLlego = false;
    const modelo: PuertoModelo = {
      async completar(mensajes): Promise<RespuestaModelo> {
        peticiones.push(JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[]);
        // Como en producción (18:00:18): B llega mientras el cerebro redacta la respuesta de A; su trabajo se apunta en la
        // ráfaga en espera y espera su silencio.
        if (!bLlego) {
          bLlego = true;
          await webhook(m, tB);
          assert.deepEqual(await procesar(m, tB), { esperar: true });
          return fin('Para diciembre te cuento las fechas en un momento.');
        }
        return fin(/20/.test(ultimoDeElla(mensajes)) ? RESPUESTA_C : RESPUESTA_AB);
      },
    };
    const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
    m.casos.cerebroHerramientas = new CerebroHerramientas({
      modelo,
      crm: doble.crm as DependenciasCerebro['crm'],
      estado: estadoSobreHistorial(memoria),
      memoria,
      mensajes: mensajesSobreHistorial(memoria),
      seudonimiza: true,
      log: { warn: () => undefined },
    });
    try {
      await webhook(m, tA);
      assert.deepEqual(await procesar(m, tA), { esperar: true }, 'A espera el silencio');
      ahora += 8_100;
      const a = await procesar(m, tA);
      assert.equal('estado' in a && a.estado, 'enviado');
      const filaB = (await sql(m, `SELECT estado, motivo, flags FROM turnos WHERE chatwoot_mensaje_id = 70002`))[0]!;
      assert.equal(filaB['motivo'], 'rafaga_agrupada');
      assert.ok((filaB['flags'] as string[]).includes('cerebro:mensajes_nuevos'), 'B lo absorbió el turno de A');
      // La ráfaga en espera ya no guarda a B.
      const espera = (await sql(m, `SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = ${conversacionId}`))[0]!['rafaga_en_espera'];
      assert.equal(espera, null, `B sigue en la ráfaga en espera: ${JSON.stringify(espera)}`);
      // El trabajo de B despierta: ya tiene su fila, no responde.
      ahora += 900;
      const b = await procesar(m, tB);
      assert.ok(!('esperar' in b) && b.estado !== 'enviado', JSON.stringify(b));
      // C llega 11 s después.
      ahora = horaDelPaso({ conversacion: conversacionId, enS: 20 });
      await webhook(m, tC);
      const antes = peticiones.length;
      let c: Awaited<ReturnType<typeof procesar>> = { esperar: true };
      for (let i = 0; i < 6 && 'esperar' in c; i++) {
        c = await procesar(m, tC);
        if ('esperar' in c) ahora += 4_000;
      }
      assert.equal('estado' in c && c.estado, 'enviado');
      const filaC = (await sql(m, `SELECT flags FROM turnos WHERE chatwoot_mensaje_id = 70004`))[0]!;
      const flagsC = filaC['flags'] as string[];
      assert.ok(flagsC.includes('rafaga_mensajes:1'), `C se unió a lo ya respondido: ${flagsC.filter((f) => f.startsWith('rafaga')).join(', ')}`);
      assert.ok(flagsC.includes('rafaga_disparo:silencio'), 'el tope no cuenta desde B');
      // Lo que el modelo recibe como mensaje de este turno es solo C; la respuesta a A y B ya está en el historial.
      const deC = peticiones.slice(antes);
      assert.ok(deC.length > 0);
      assert.doesNotMatch(ultimoDeElla(deC[0]!), /no estoy en el pa/i, 'el texto de B no vuelve como mensaje nuevo');
      assert.match(ultimoDeElla(deC[0]!), /el 20/);
      assert.ok(deC[0]!.some((x) => x.role === 'assistant' && contenido(x).includes(RESPUESTA_AB)), 'el historial trae la respuesta que acaba de salir');
      const enviados = m.llamadas.filter((l) => l.conversacion === conversacionId && l.metodo === 'enviar').map((l) => String(l.args[0]));
      assert.equal(enviados.length, 2, enviados.join('\n---\n'));
    } finally {
      relojAgenda.ahora = () => new Date();
      await m.cerrar();
    }
  });
});

describe('dos turnos de la misma conversación a la vez', () => {
  it('mientras se envía la respuesta del motor (sin el modelo), el turno del mensaje siguiente espera y no envía en paralelo', async () => {
    // Una conversación nueva que no autoriza sus datos: esa respuesta la da siempre el motor (una guarda, nunca el modelo;
    // llamadas_modelo = 0), el caso que antes no frenaba al turno siguiente mientras se enviaba.
    const m = await montar('produccion');
    const conversacionId = CONVERSACION_NUEVA;
    const chatwoot = (m.casos as unknown as { chatwoot: PuertoChatwoot }).chatwoot;
    const enviarOriginal = chatwoot.enviar.bind(chatwoot);
    let soltar: () => void = () => undefined;
    const bloqueo = new Promise<void>((r) => (soltar = r));
    let avisarEnviando: () => void = () => undefined;
    const enviando = new Promise<void>((r) => (avisarEnviando = r));
    let enVuelo = 0;
    let maxEnVuelo = 0;
    let primero = true;
    chatwoot.enviar = async (c, t) => {
      enVuelo += 1;
      maxEnVuelo = Math.max(maxEnVuelo, enVuelo);
      try {
        if (primero) {
          primero = false;
          avisarEnviando();
          await bloqueo;
        }
        return await enviarOriginal(c, t);
      } finally {
        enVuelo -= 1;
      }
    };
    try {
      const tA = m.trabajo({ conversacion: conversacionId, texto: 'no autorizo el servicio de mis datos', enS: 0 }, '71001');
      const tB = m.trabajo({ conversacion: conversacionId, texto: 'quiero información del plan premium', enS: 2 }, '71002');
      await webhook(m, tA);
      const a = m.casos.procesar(tA);
      await enviando;
      const fila = (await sql(m, `SELECT estado, llamadas_modelo FROM turnos WHERE chatwoot_mensaje_id = 71001`))[0]!;
      assert.equal(fila['estado'], 'enviando');
      assert.equal(Number(fila['llamadas_modelo']), 0, 'respondió el motor');
      // B llega mientras A se envía (otro trabajo de la cola, en paralelo).
      await webhook(m, tB);
      const b1 = await procesar(m, tB);
      assert.deepEqual(b1, { esperar: true }, 'B decidió y envió en paralelo con A');
      soltar();
      await a;
      const b2 = await procesar(m, tB);
      assert.ok(!('esperar' in b2), 'terminado el primero, el segundo sigue');
      assert.equal(maxEnVuelo, 1, 'nunca dos envíos a la vez en la misma conversación');
    } finally {
      soltar();
      await m.cerrar();
    }
  });
});

describe('el candado del turno del motor no frena lo urgente ni dura de más', () => {
  const sqlEn = (m: Montaje) => (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<unknown> }).query.bind(m.db);
  it('con un envío del motor en curso, un mensaje de riesgo vital no espera; uno normal sí', async () => {
    const m = await montar('produccion');
    try {
      const enviando = (id: string, hace: string) =>
        sqlEn(m)(
          `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags, recibido_en) VALUES (gen_random_uuid(), $1, 9284, 'enviando', '[]', now() - $2::interval)`,
          [id, hace],
        );
      await enviando('72000', '5 seconds');
      const normal = m.trabajo({ conversacion: '9284', texto: 'quiero información del plan premium', enS: 1 }, '72001');
      assert.deepEqual(await procesar(m, normal), { esperar: true }, 'el normal espera al envío del motor');
      const urgente = m.trabajo({ conversacion: '9284', texto: 'me quiero morir', enS: 2 }, '72002');
      assert.ok(!('esperar' in (await procesar(m, urgente))), 'el riesgo vital no espera');
    } finally {
      await m.cerrar();
    }
  });
  it('un envío del motor atascado (más de 45 s) deja de frenar', async () => {
    const m = await montar('produccion');
    try {
      await sqlEn(m)(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags, recibido_en) VALUES (gen_random_uuid(), 73000, 9285, 'enviando', '[]', now() - interval '1 minute')`);
      const t = m.trabajo({ conversacion: '9285', texto: 'quiero información del plan premium', enS: 1 }, '73001');
      assert.ok(!('esperar' in (await procesar(m, t))));
    } finally {
      await m.cerrar();
    }
  });
});

describe('conversación 3654: ver_horarios desde la fecha que ella dice', () => {
  const relojAntes = relojAgenda.ahora;
  before(() => {
    relojAgenda.ahora = () => AHORA;
  });
  after(() => {
    relojAgenda.ahora = relojAntes;
  });

  /** Un CRM como el real: devuelve franjas desde `desde` y nunca más allá del horizonte (14 días desde hoy). */
  function crmConHorizonte(opciones: { ignoraDesde?: boolean } = {}) {
    const base = crmFalso();
    const consultas: { desde?: string; dias?: number }[] = [];
    const todas = franjasDeLaSemana('2026-11-12', 14).map((f) => ({ inicio: f.inicio, fin: f.fin, cupoLibre: 2 }));
    return {
      ...base,
      consultas,
      async agendaIaFranjas(q: { desde?: string; dias?: number }) {
        consultas.push({ ...q });
        const desde = opciones.ignoraDesde ? null : (q.desde ?? null);
        const dias = q.dias ?? 7;
        const hasta = desde ? new Date(Date.parse(`${desde}T00:00:00-05:00`) + dias * 86_400_000).toISOString().slice(0, 10) : null;
        return {
          activa: true,
          zona: 'America/Bogota' as const,
          motivo: null,
          franjas: todas.filter((f) => !desde || (f.inicio.slice(0, 10) >= desde && f.inicio.slice(0, 10) < hasta!)),
        };
      },
    };
  }

  it('«vuelvo el 30 de noviembre» (más allá de la agenda abierta): no hay cupos desde esa fecha y ninguno anterior', async () => {
    const crm = crmConHorizonte();
    const c = conversacion({ crm: crm as unknown as ReturnType<typeof crmFalso> });
    const t = await c.turno('quiero la asesoría pero vuelvo el 30 de noviembre', [
      herramienta(['ver_horarios', { desde: '2026-11-30' }]),
      texto('Para desde el 30 de noviembre todavía no tengo cupos abiertos; si quieres, te escribo cuando abra la agenda.'),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'ver_horarios') as { disponible?: boolean; opciones?: unknown[]; nota?: string };
    assert.equal(r.disponible, false, JSON.stringify(r));
    assert.equal(r.opciones, undefined, 'ningún cupo anterior a la fecha');
    assert.match(r.nota ?? '', /desde el lunes 30 de noviembre/);
    assert.match(r.nota ?? '', /sin ofrecerle ninguna fecha anterior/);
    assert.ok(crm.consultas.some((q) => q.desde === '2026-11-30'), `se consultó desde la fecha: ${JSON.stringify(crm.consultas)}`);
    assert.ok(t.r!.flags.includes('agenda:sin_cupos_desde'));
    assert.ok(!t.r!.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), 'no ofreció nada');
  });

  it('«después del 17» con agenda abierta: solo cupos desde el 17, aunque el CRM devolviera anteriores o pida un día antes', async () => {
    const crm = crmConHorizonte({ ignoraDesde: true });
    const c = conversacion({ crm: crm as unknown as ReturnType<typeof crmFalso> });
    const t = await c.turno('puedo después del 17', [
      herramienta(['ver_horarios', { desde: '2026-11-17', dia: '2026-11-13' }]),
      texto('Desde el 17 tengo estos cupos.'),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'ver_horarios') as { opciones?: { opcion: number; cuando: string }[] };
    assert.ok(r.opciones?.length, JSON.stringify(r));
    const ofrecidas = t.r!.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length, 'agenda_ia:ofrecida='.length + 10));
    assert.ok(ofrecidas.length > 0);
    for (const fecha of ofrecidas) assert.ok(fecha >= '2026-11-17', `ofreció ${fecha}, antes de la fecha que ella dijo`);
  });
});

describe('conversación 3655: un cierre idéntico al último mensaje no se repite', () => {
  const CIERRE = 'Con gusto 😊 Que estés muy bien.';
  it('el segundo «Gracias» no recibe el mismo texto: otra frase del motor', () => {
    const r = cierreSinRepetir(CIERRE, ['despedida', 'cierre_gracias'], ['Ya tienes tu cita.', CIERRE]);
    assert.ok(r);
    assert.equal(r.flag, FLAG_CIERRE_NO_REPETIDO);
    assert.ok(r.respuesta && r.respuesta !== CIERRE);
  });
  it('un saludo idéntico al anterior: la frase corta del motor y, si también se dijo, nada', () => {
    const saludo = '¡Hola de nuevo! ¿En qué te ayudo?';
    assert.deepEqual(cierreSinRepetir(saludo, ['saludo'], [saludo]), { respuesta: '¿En qué te puedo ayudar?', flag: FLAG_CIERRE_NO_REPETIDO });
    assert.deepEqual(cierreSinRepetir('¿En qué te puedo ayudar?', ['saludo_repetido'], ['¿En qué te puedo ayudar?']), { respuesta: null, flag: FLAG_CIERRE_YA_DICHO });
  });
  it('lo que no es cierre ni saludo, o no repite el último mensaje, sale tal cual', () => {
    assert.equal(cierreSinRepetir('¿Cuál horario te sirve?', ['agenda'], ['¿Cuál horario te sirve?']), null);
    assert.equal(cierreSinRepetir(CIERRE, ['despedida'], [CIERRE, 'Ya tienes tu cita.']), null);
  });
});
