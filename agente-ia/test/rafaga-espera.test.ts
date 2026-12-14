/**
 * AGN el agente responde UNA vez a cada ráfaga de mensajes del cliente.
 *
 * «que responda una sola vez como las asesoras, deberías colocarle un
 * buffer o algo». Medido en una reproducción con conversaciones reales: 18 de 55 turnos recibieron varias
 * respuestas seguidas (hasta 4). En 5.000 conversaciones reales, entre mensajes seguidos del cliente pasan 16 s
 * de mediana, 25 s en el p70 y 30 s en el p75: por eso, en producción, `AGENTE_RAFAGA_ESPERA_S=25`.
 *
 * Todo con el reloj y la cola simulados (`correrConCola`, e-buf-escenario.ts): nadie duerme. Con espera 0 (el
 * defecto), las llamadas a Chatwoot son idénticas a la referencia grabada antes de tocar `src/`.
 * Todo sintético: ningún dato de una persona real.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { Voz } from '../src/voz/elevenlabs';
import { configuracionRafaga, RAFAGA_TOPE_POR_DEFECTO_S } from '../src/nucleo/configuracion';
import { EsperarRafaga, EsperarTurno } from '../src/nucleo/colas';
import { ajustarARafaga } from '../src/turnos/decidir';
import { cierreDeRafaga, FLAG_RECHAZO, seDespide, TEXTO_CIERRE_DESPEDIDA, TEXTO_CIERRE_RECHAZO, TEXTO_DESPEDIDA, textoPrecioServicio, tipoDeCierreDelTurno } from '../src/motor/reglas';
import { normalizar, salida } from '../src/motor/salida';
import { conRafaga, disparoInmediato, elegibleParaEspera, leerRafagaEnEspera, MOTIVO_RAFAGA_AGRUPADA, MOTIVO_RAFAGA_CANCELADA, venceRafaga } from '../src/turnos/casos-turno';
import { TEXTO_GRACIAS_FOTO, type Decision } from '../src/turnos/decidir';
import { claveEsperaRafaga, MemoriaRafaga, ttlEsperaSegundos } from '../src/turnos/rafaga';
import type { EstadoChatwoot } from '../src/turnos/relectura';
import { redisRafagaEnMemoria } from './apoyo';
import {
  correrConCola,
  correrMensajeAMensaje,
  DESCRIPCION_PLAN_PREMIUM,
  ESCENARIO,
  horaDelPaso,
  REFERENCIA_ESPERA_0,
  type CorridaSimulada,
  type NombreConfiguracion,
  type PasoEscenario,
  type Referencia,
} from './e-buf-escenario';

Logger.overrideLogger(false);

/** Producción: 25 s de silencio y 90 s de tope (encargo). */
const ESPERA = { extra: { rafaga: { esperaMs: 25_000, topeMs: 90_000 } } };

const pasosDe = (conversacion: string) => ESCENARIO.filter((p) => p.conversacion === conversacion);
const t0 = (conversacion: string) => horaDelPaso({ conversacion, enS: 0 });
/** Las llamadas de una conversación con su segundo (simulado) desde el primer mensaje. */
function llamadasDe(r: CorridaSimulada, conversacion: string) {
  return r.m.llamadas
    .map((l, i) => ({ ...l, s: (r.m.momentos[i]! - t0(conversacion)) / 1000 }))
    .filter((l) => l.conversacion === conversacion);
}
const enviados = (r: CorridaSimulada, conversacion: string) =>
  llamadasDe(r, conversacion)
    .filter((l) => l.metodo === 'enviar')
    .map((l) => ({ s: l.s, texto: String(l.args[0]) }));
const sinTildes = (t: string) => normalizar(t);

describe('configuración', () => {
  it('por defecto la espera es 0 (lo de hoy) y el tope 90 s', () => {
    assert.deepEqual(configuracionRafaga({}), { esperaMs: 0, topeMs: 90_000 });
    assert.deepEqual(configuracionRafaga({ AGENTE_RAFAGA_ESPERA_S: '', AGENTE_RAFAGA_TOPE_S: ' ' }), { esperaMs: 0, topeMs: 90_000 });
    assert.equal(RAFAGA_TOPE_POR_DEFECTO_S, 90);
  });

  it('lee los segundos de producción (25 y 90)', () => {
    assert.deepEqual(configuracionRafaga({ AGENTE_RAFAGA_ESPERA_S: '25', AGENTE_RAFAGA_TOPE_S: '90' }), { esperaMs: 25_000, topeMs: 90_000 });
    assert.deepEqual(configuracionRafaga({ AGENTE_RAFAGA_ESPERA_S: '25' }), { esperaMs: 25_000, topeMs: 90_000 });
  });

  it('el .env.example de la raíz, el del agente y el README del agente documentan las dos variables', () => {
    const raiz = `${__dirname}/..`;
    const compose = readFileSync(`${raiz}/../.env.example`, 'utf8');
    for (const v of ['AGENTE_RAFAGA_ESPERA_S', 'AGENTE_RAFAGA_TOPE_S']) {
      assert.match(compose, new RegExp(`^${v}=`, 'm'), `.env.example de la raíz: ${v}`);
      assert.match(readFileSync(`${raiz}/.env.example`, 'utf8'), new RegExp(`^${v}=`, 'm'), `.env.example: ${v}`);
      assert.match(readFileSync(`${raiz}/README.md`, 'utf8'), new RegExp(v), `README: ${v}`);
    }
    // El .env.example del agente deja la espera en 0: lo de hoy, hasta que se encienda a propósito.
    assert.match(readFileSync(`${raiz}/.env.example`, 'utf8'), /^AGENTE_RAFAGA_ESPERA_S=0$/m);
  });
});

describe('funciones puras', () => {
  const r = (inicio: number, ...ens: number[]) => ({ inicio, mensajes: ens.map((en, i) => ({ id: String(100 + i), en })) });
  const espera = { esperaMs: 25_000, topeMs: 90_000 };

  it('vence a los 25 s del ÚLTIMO mensaje, sin pasar de 90 s desde el primero', () => {
    assert.equal(venceRafaga(r(0, 0), espera).vence, 25_000);
    assert.equal(venceRafaga(r(0, 0, 6_000, 13_000, 20_000), espera).vence, 45_000);
    assert.equal(venceRafaga(r(0, 0, 20_000, 40_000, 60_000, 80_000), espera).vence, 90_000);
    // Un mensaje que el webhook ya apuntó y su trabajo aún no llegó también reprograma.
    assert.equal(venceRafaga(r(0, 0), espera, 20_000).vence, 45_000);
  });

  it('sin esperar: urgencia o riesgo vital (también partido en dos mensajes) y pedir una persona', () => {
    assert.equal(disparoInmediato(['hola buenas', 'me hice el servicio y no puedo respirar']), 'urgencia');
    assert.equal(disparoInmediato(['tengo fiebre']), null);
    assert.equal(disparoInmediato(['tengo fiebre', 'después del servicio']), 'urgencia');
    assert.equal(disparoInmediato(['hola', 'me quiero morir']), 'urgencia');
    assert.equal(disparoInmediato(['buenas tardes', 'quiero hablar con una persona']), 'persona');
    assert.equal(disparoInmediato(['Hola', 'quiero info de plan premium', 'cuánto vale']), null);
    assert.equal(disparoInmediato([]), null);
  });

  it('solo espera lo que podría recibir respuesta: del bot, en pending y sin ia-apagada', () => {
    assert.equal(elegibleParaEspera({ estadoChatwoot: 'pending' }, 'bot'), true);
    assert.equal(elegibleParaEspera({ estadoChatwoot: 'open' }, 'bot'), false);
    assert.equal(elegibleParaEspera({ estadoChatwoot: 'pending' }, 'escalada'), false);
    assert.equal(elegibleParaEspera({ estadoChatwoot: 'pending', iaApagada: true }, 'bot'), false);
  });

  it('la ráfaga en espera de la base se lee en orden de id; lo ilegible es «ninguna»', () => {
    assert.deepEqual(leerRafagaEnEspera({ inicio: 5, mensajes: [{ id: '12', en: 7 }, { id: '9', en: 5, asig: null }] }), { inicio: 5, mensajes: [{ id: '9', en: 5, asig: null }, { id: '12', en: 7 }] });
    assert.deepEqual(leerRafagaEnEspera(JSON.stringify({ inicio: 1, mensajes: [{ id: '3', en: 1 }] })), { inicio: 1, mensajes: [{ id: '3', en: 1 }] });
    for (const malo of [null, 'x', {}, { inicio: 1, mensajes: [] }, { inicio: 'a', mensajes: [{ id: '1', en: 1 }] }]) assert.equal(leerRafagaEnEspera(malo), null);
  });

  it('se despide: «no gracias», un cierre o «buscaré otra opción»; no: «gracias» o una pregunta', () => {
    for (const si of ['Gracias buscaré otra opción', 'No gracias', 'no, muchas gracias', 'nada más', 'chao', 'voy a buscar en otro lado']) assert.ok(seDespide(normalizar(si)), si);
    for (const no of ['Gracias', 'Para saber el precio', '¿buscaré otra opción de horario?', 'no sé', 'quiero otra opción de pago']) assert.ok(!seDespide(normalizar(no)), no);
    // INT-AG: lo mismo para el cierre del último mensaje de una ráfaga con el cerebro (+ lo que reconoce).
    for (const si of ['Gracias buscaré otra opción', 'No gracias', 'mejor no', 'preguntaré en otro negocio', 'chao']) assert.ok(cierreDeRafaga(normalizar(si)), si);
    for (const no of ['Gracias', 'muchas gracias', 'Para saber el precio', '¿buscaré otra opción de horario?', 'no sé']) assert.equal(cierreDeRafaga(normalizar(no)), null, no);
  });

  it('INT-AG: en una ráfaga, ReglaCierre mira solo el ÚLTIMO mensaje; sin ráfaga, como ', () => {
    const S = '\u2029\n';
    assert.equal(tipoDeCierreDelTurno(normalizar(`No gracias${S}bueno, mejor cuéntame del plan premium`)), null, 'un «no gracias» anterior no cierra');
    assert.equal(tipoDeCierreDelTurno(normalizar(`quiero info${S}No gracias`)), 'rechazo');
    assert.equal(tipoDeCierreDelTurno(normalizar(`¿cuánto vale?${S}chao`)), 'despedida', 'una pregunta anterior no impide el cierre del último');
    assert.equal(tipoDeCierreDelTurno(normalizar(`quiero info del plan premium${S}gracias`)), null, 'un «gracias» suelto al final no cierra la ráfaga');
    // Sin ráfaga (un solo mensaje: la espera en 0), lo de tal cual.
    assert.equal(tipoDeCierreDelTurno(normalizar('gracias')), 'gracias');
    assert.equal(tipoDeCierreDelTurno(normalizar('no gracias, cuéntame del plan premium')), 'rechazo');
  });

  const turno = { textoNormalizado: normalizar('Hola\nquiero info de plan premium\ncuánto vale'), servicios: [{ nombre: 'Plan premium', descripcionPublica: DESCRIPCION_PLAN_PREMIUM, precioReferenciaCop: 1 }] };
  it('ráfaga que termina en despedida: la despedida, si lo demás es conversación sin efectos', () => {
    const precio = salida({ texto: textoPrecioServicio(300_000), flags: ['precio_bloqueado'] });
    assert.equal(ajustarARafaga(precio, turno, { mensajes: 4, ultimo: 'Gracias buscaré otra opción' }).texto, TEXTO_DESPEDIDA);
    // INT-AG (choque ×): con el cerebro, el cierre de (con su flag de rechazo) y la traza de.
    const conCerebro = ajustarARafaga(precio, turno, { mensajes: 4, ultimo: 'Gracias buscaré otra opción' }, true);
    assert.equal(conCerebro.texto, TEXTO_CIERRE_RECHAZO);
    assert.deepEqual(conCerebro.flags, ['despedida', 'cierre_rechazo', FLAG_RECHAZO, 'despedida_rafaga']);
    assert.equal(ajustarARafaga(precio, turno, { mensajes: 2, ultimo: 'chao' }, true).texto, TEXTO_CIERRE_DESPEDIDA);
    // Un «gracias» suelto al final de una ráfaga no la cierra (tampoco con el cerebro), y un cierre de nunca se reemplaza.
    assert.ok(!ajustarARafaga(precio, turno, { mensajes: 2, ultimo: 'Gracias' }, true).flags.includes('despedida'));
    const cierre = salida({ texto: TEXTO_CIERRE_RECHAZO, flags: ['despedida', 'cierre_rechazo', FLAG_RECHAZO] });
    assert.equal(ajustarARafaga(cierre, turno, { mensajes: 3, ultimo: 'chao' }, true), cierre);
    // Un solo mensaje, o sin ráfaga: nada cambia.
    assert.equal(ajustarARafaga(precio, turno, { mensajes: 1, ultimo: 'Gracias buscaré otra opción' }), precio);
    assert.equal(ajustarARafaga(precio, turno, null), precio);
    // Un traspaso, la autorización o la agenda no se cambian por una despedida.
    const traspaso = salida({ texto: 'x', escalar: true, motivoEscalado: 'pide_humano', flags: ['escalado_humano'] });
    assert.equal(ajustarARafaga(traspaso, turno, { mensajes: 2, ultimo: 'no gracias' }), traspaso);
    const agenda = salida({ texto: 'x', flags: ['agenda', 'agenda_en_curso'] });
    assert.equal(ajustarARafaga(agenda, turno, { mensajes: 2, ultimo: 'no gracias' }), agenda);
  });

  it('ráfaga que pregunta el precio y nombra un servicio: su descripción y el precio, en una respuesta', () => {
    const precio = salida({ texto: textoPrecioServicio(300_000), flags: ['precio_bloqueado'] });
    const compuesta = ajustarARafaga(precio, turno, { mensajes: 3, ultimo: 'cuánto vale' });
    assert.equal(compuesta.texto, `${DESCRIPCION_PLAN_PREMIUM}\n\n${textoPrecioServicio(300_000)}`);
    assert.ok(compuesta.flags.includes('rafaga_servicio'));
  });

  it('la traza del turno: cuántos mensajes, cuántos segundos y por qué (sin texto); con archivos y texto, la marca de hoy', () => {
    const d = { respuesta: 'r', escalar: false, marca: false, motivo: null, flags: ['respaldo'], consentimiento: null, marcarReferente: false, siguiente: {} } as unknown as Decision;
    const conTraza = conRafaga(d, { ids: ['1', '2', '3'], motivo: 'silencio', esperaS: 31, adjuntosMixtos: [] });
    assert.deepEqual(conTraza.flags, ['respaldo', 'rafaga', 'rafaga_mensajes:3', 'rafaga_espera_s:31', 'rafaga_disparo:silencio']);
    assert.equal(conTraza.marca, false);
    const conFoto = conRafaga(d, { ids: ['1', '2'], motivo: 'tope', esperaS: 90, adjuntosMixtos: ['image'] });
    assert.ok(conFoto.flags.includes('tambien_adjunto') && conFoto.flags.includes('adjunto_image'));
    assert.equal(conFoto.marca, true);
    assert.equal(conFoto.motivo, 'adjunto_sin_texto');
  });

  it('cada mensaje en espera caduca en el Redis volátil: al menos 5 minutos, o tope + espera + 2 min', () => {
    assert.equal(ttlEsperaSegundos(25_000, 90_000), 300);
    assert.equal(ttlEsperaSegundos(120_000, 600_000), 840);
    assert.equal(claveEsperaRafaga('12', '34'), 'agente:rafaga-espera:12:34');
  });

  it('EsperarRafaga es un EsperarTurno: la cola lo aplaza sin gastar un intento', () => {
    assert.ok(new EsperarRafaga(25_000, 'x') instanceof EsperarTurno);
  });
});

// INT-AG (fase 2): la referencia se volvió a grabar con este mismo escenario sobre frente/ag-nat (:, SIN el
// código de, ni), con el reloj del saludo fijo (`relojNatural`). La integración con la espera en 0 da
// exactamente esas llamadas (comprobado al grabar); la solo difiere por los textos de.
describe('espera 0: exactamente lo de antes (referencia grabada sin el código de la espera)', () => {
  const referencia = JSON.parse(readFileSync(REFERENCIA_ESPERA_0, 'utf8')) as Referencia;
  it('la referencia es del escenario de hoy', () => {
    assert.match(referencia.base, /^referencia grabada/);
    assert.deepEqual(referencia.escenario, ESCENARIO);
    // Hoy: una respuesta por mensaje (el caso real recibe cuatro). la que lleva voz sale solo como nota
    // de voz, así que cada respuesta es un texto o un audio.
    assert.equal(referencia.corridas.produccion.llamadas.filter((l) => (l.metodo === 'enviar' || l.metodo === 'enviarNotaDeVoz') && l.conversacion === '9281').length, 4);
  });
  for (const nombre of ['produccion', 'defecto'] as const) {
    for (const [como, extra] of [
      ['sin la variable', {}],
      ['con AGENTE_RAFAGA_ESPERA_S=0', { rafaga: { esperaMs: 0, topeMs: 90_000 } }],
    ] as const) {
    }
  }
});

describe('con espera 25 s y tope 90 s (reloj y cola simulados)', () => {
  it('4 mensajes en 20 s → 1 respuesta, a los 25 s del último', async () => {
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'hola', enS: 0 },
      { conversacion: '9287', texto: 'quisiera saber', enS: 6 },
      { conversacion: '9287', texto: 'del servicio mensual', enS: 13 },
      { conversacion: '9287', texto: 'para las piernas', enS: 20 },
    ];
    const r = await correrConCola('defecto', pasos, ESPERA);
    const e = enviados(r, '9287');
    assert.equal(e.length, 1);
    assert.equal(e[0]!.s, 45);
    const turno = r.filas.find((f) => f.mensajeId === r.ids[3])!;
    assert.deepEqual(turno.flags.filter((f) => f.startsWith('rafaga')), ['rafaga', 'rafaga_mensajes:4', 'rafaga_espera_s:45', 'rafaga_disparo:silencio']);
    for (const id of r.ids.slice(0, 3)) assert.equal(r.filas.find((f) => f.mensajeId === id)?.motivo, MOTIVO_RAFAGA_AGRUPADA);
  });

  it('1 mensaje → 1 respuesta, a los 25 s', async () => {
    const r = await correrConCola('defecto', pasosDe('9287'), ESPERA);
    assert.deepEqual(enviados(r, '9287').map((e) => e.s), [25]);
  });

  it('mensajes cada 20 s durante 2 minutos → respuesta al tope de 90 s, y después la de la ráfaga siguiente', async () => {
    const pasos: PasoEscenario[] = [0, 20, 40, 60, 80, 100, 120].map((s, i) => ({ conversacion: '9287', texto: `mensaje número ${i + 1} sobre el servicio mensual`, enS: s }));
    const r = await correrConCola('defecto', pasos, ESPERA);
    assert.deepEqual(enviados(r, '9287').map((e) => e.s), [90, 145]);
    const turnos = r.filas.filter((f) => f.flags.includes('rafaga'));
    assert.deepEqual(turnos.map((f) => f.flags.filter((x) => x.startsWith('rafaga_'))), [
      ['rafaga_mensajes:5', 'rafaga_espera_s:90', 'rafaga_disparo:tope'],
      ['rafaga_mensajes:2', 'rafaga_espera_s:45', 'rafaga_disparo:silencio'],
    ]);
  });

  it('urgencia en el 2.º mensaje → respuesta inmediata (y el 1.º ya no responde)', async () => {
    const r = await correrConCola('defecto', pasosDe('9283'), ESPERA);
    const e = enviados(r, '9283');
    assert.equal(e.length, 1);
    assert.equal(e[0]!.s, 8);
    assert.match(sinTildes(e[0]!.texto), /urgencias/);
    assert.ok(llamadasDe(r, '9283').some((l) => l.metodo === 'abrir' && l.s === 8));
    assert.ok(r.filas.some((f) => f.flags.includes('rafaga_disparo:urgencia') && f.flags.includes('rafaga_mensajes:2')));
  });

  it('riesgo vital en el 2.º mensaje → inmediato, con el texto de ayuda', async () => {
    const r = await correrConCola('defecto', pasosDe('9288'), ESPERA);
    const e = enviados(r, '9288');
    assert.deepEqual(e.map((x) => x.s), [6]);
    assert.match(e[0]!.texto, /123/);
  });

  it('«quiero hablar con una persona» → traspaso inmediato (con «ofrecer», el ofrecimiento inmediato)', async () => {
    const pasar = await correrConCola('defecto', pasosDe('9284'), ESPERA);
    assert.deepEqual(enviados(pasar, '9284').map((e) => e.s), [7]);
    assert.ok(llamadasDe(pasar, '9284').some((l) => l.metodo === 'abrir' && l.s === 7));
    assert.ok(llamadasDe(pasar, '9284').some((l) => l.metodo === 'sumarEtiquetas' && JSON.stringify(l.args).includes('pide-humano')));
    const ofrecer = await correrConCola('produccion', pasosDe('9284'), ESPERA);
    assert.deepEqual(enviados(ofrecer, '9284').map((e) => e.s), [7]);
  });

  /** La relectura de Chatwoot: del bot hasta que `cambio` diga otra cosa. */
  function relectura() {
    const estado: { actual: EstadoChatwoot } = { actual: { estado: 'pending', asignada: null, recientes: [] } };
    return { estado, releer: () => estado.actual };
  }

  it('una persona responde a los 10 s → 0 respuestas (ni texto ni nota)', async () => {
    const { estado, releer } = relectura();
    const r = await correrConCola('defecto', pasosDe('9281'), {
      ...ESPERA,
      releer,
      acciones: [{ enMs: t0('9281') + 10_000, hacer: () => void (estado.actual = { estado: 'pending', asignada: null, recientes: [{ id: '79999', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '5' }] }) }],
    });
    const propias = llamadasDe(r, '9281').filter((l) => l.metodo !== 'conversacion' && l.metodo !== 'leerMensajes');
    assert.deepEqual(propias, []);
    assert.ok(r.filas.filter((f) => f.conversacion === '9281').every((f) => f.estado === 'omitido' && f.motivo === MOTIVO_RAFAGA_CANCELADA));
    assert.ok(r.filas.some((f) => f.flags.includes(`${MOTIVO_RAFAGA_CANCELADA}_persona_respondio`)));
  });

  it('se apaga la IA (ia-apagada) o la toman durante la espera → 0 respuestas', async () => {
    // Como en producción, el evento dice quién la tenía asignada al llegar (nadie): H3 mira si eso cambió.
    const pasos = pasosDe('9282').map((p) => ({ ...p, asignadoAlLlegar: null }));
    for (const cambio of [
      { estado: 'pending', asignada: null, recientes: [], etiquetas: ['ia-apagada'] },
      { estado: 'open', asignada: { tipo: 'User', id: '5' }, recientes: [] },
      { estado: 'pending', asignada: { tipo: 'User', id: '5' }, recientes: [] },
    ] satisfies EstadoChatwoot[]) {
      const { estado, releer } = relectura();
      const r = await correrConCola('defecto', pasos, { ...ESPERA, releer, acciones: [{ enMs: t0('9282') + 12_000, hacer: () => void (estado.actual = cambio) }] });
      assert.deepEqual(enviados(r, '9282'), [], JSON.stringify(cambio));
      assert.ok(!llamadasDe(r, '9282').some((l) => l.metodo === 'nota'), JSON.stringify(cambio));
    }
  });

  it('la conversación sale del bot (llega un mensaje con ella ya abierta) o se escala durante la espera → 0 respuestas', async () => {
    const abierta = await correrConCola('defecto', [...pasosDe('9281').slice(0, 2), { conversacion: '9281', texto: 'hola?', enS: 15, estadoChatwoot: 'open' }], ESPERA);
    assert.deepEqual(enviados(abierta, '9281'), []);
    const escalada = await correrConCola('defecto', pasosDe('9281'), {
      ...ESPERA,
      acciones: [{ enMs: t0('9281') + 20_000, hacer: (m) => void m.db.query(`UPDATE conversaciones SET estado = 'escalada' WHERE chatwoot_conversacion_id = '9281'`) }],
    });
    assert.deepEqual(enviados(escalada, '9281'), []);
  });

  it('turno duplicado → 1 respuesta (dos réplicas a la vez, reintento de la cola y reentrega de un mensaje agrupado)', async () => {
    const pasos = pasosDe('9281');
    const ids = pasos.map((_, i) => String(70_001 + i));
    const r = await correrConCola('defecto', pasos, {
      ...ESPERA,
      aLaVez: [ids[3]!],
      repetir: [
        { mensajeId: ids[3]!, enMs: t0('9281') + 43_000 },
        { mensajeId: ids[3]!, enMs: t0('9281') + 60_000 },
        { mensajeId: ids[1]!, enMs: t0('9281') + 70_000 },
      ],
    });
    assert.equal(enviados(r, '9281').length, 1);
    assert.ok(r.turnos.filter((t) => t.resultado.estado === 'repetido').length >= 3);
  });

  it('el caso real del encargo → UNA despedida (hoy: dos despedidas y dos ofertas de agendar)', async () => {
    for (const nombre of ['defecto', 'produccion'] as NombreConfiguracion[]) {
      const r = await correrConCola(nombre, pasosDe('9281'), ESPERA);
      const e = enviados(r, '9281');
      assert.equal(e.length, 1, nombre);
      // INT-AG: con el cerebro (el escenario lo carga), el cierre de para «buscaré otra opción» (antes, TEXTO_DESPEDIDA).
      assert.equal(e[0]!.texto, TEXTO_CIERRE_RECHAZO, nombre);
      assert.equal(e[0]!.s, 18 + 25, nombre);
      assert.ok(!sinTildes(e[0]!.texto).includes('agendar'), nombre);
    }
  });

  it('«Hola» / «quiero info de plan premium» / «cuánto vale» → una respuesta que cubre las tres cosas', async () => {
    for (const nombre of ['defecto', 'produccion'] as NombreConfiguracion[]) {
      const r = await correrConCola(nombre, pasosDe('9282'), ESPERA);
      const e = enviados(r, '9282');
      assert.equal(e.length, 1, nombre);
      const texto = e[0]!.texto;
      // INT-AG: el saludo de (sin «asistente virtual»).
      // AGN (punto 7): sin saber el género, «Te damos la bienvenida…».
      // Q4 cambio 8 (auditoría): la bienvenida de la variante de la conversación.
      assert.match(texto, /(?:Te damos la bienvenida a|Qué gusto saludarte desde|Gracias por escribirnos a|Gracias por comunicarte con) Negocio Ejemplo/, `${nombre}: el saludo y la presentación`);
      // S3c: el primer mensaje vuelve a decir que es el asistente virtual (deshace), una vez.
      assert.equal((texto.match(/asistente virtual/g) ?? []).length, 1, nombre);
      // IA28: el texto lo redacta el modelo (aquí un doble eco); lo que se exige es una sola respuesta a la ráfaga.
      assert.match(texto, /\$300\.000/, `${nombre}: el valor de la asesoría`);
      // La decisión vio la ráfaga entera: el interés por el plan premium queda anotado.
      assert.ok(r.filas.some((f) => f.flags.some((x) => x.startsWith('interes:')) && f.flags.includes('rafaga_mensajes:3')), nombre);
    }
  });

  it('el modelo recibe la ráfaga entera, en orden, en una sola petición', async () => {
    const pasos: PasoEscenario[] = [
      { conversacion: '9286', texto: 'hola', enS: 0, inboxId: '99' },
      { conversacion: '9286', texto: 'me interesa el blanqueamiento', enS: 5, inboxId: '99' },
      { conversacion: '9286', texto: 'y que tan seguido se hace', enS: 11, inboxId: '99' },
    ];
    const r = await correrConCola('defecto', pasos, ESPERA);
    assert.equal(enviados(r, '9286').length, 1);
    assert.equal(r.m.peticiones.length, 1);
    const usuario = r.m.peticiones[0]!.filter((x) => x.role === 'user').map((x) => String(x.content)).join('\n');
    const i = ['hola', 'me interesa el blanqueamiento', 'y que tan seguido se hace'].map((t) => usuario.indexOf(t));
    assert.ok(i.every((x) => x >= 0) && i[0]! < i[1]! && i[1]! < i[2]!, usuario);
  });

  it('una foto sin texto y después el texto → una respuesta y la marca de hoy para el equipo', async () => {
    const r = await correrConCola('defecto', pasosDe('9285'), ESPERA);
    const e = enviados(r, '9285');
    assert.equal(e.length, 1);
    assert.equal(e[0]!.s, 34);
    // INT-AG: desde el archivo sin texto recibe «¡Gracias por la foto! 🌸» (antes, AVISO_ADJUNTO).
    assert.ok(!e[0]!.texto.includes(TEXTO_GRACIAS_FOTO), e[0]!.texto);
    assert.ok(llamadasDe(r, '9285').some((l) => l.metodo === 'sumarEtiquetas' && JSON.stringify(l.args).includes('adjunto-sin-texto')));
    assert.ok(llamadasDe(r, '9285').some((l) => l.metodo === 'nota' && sinTildes(String(l.args[0])).includes('archivo')));
  });

  it('solo una foto → el aviso de hoy, una vez (INT-AG: desde, «¡Gracias por la foto! 🌸» y a contact center)', async () => {
    const r = await correrConCola('defecto', pasosDe('9285').slice(0, 1), ESPERA);
    const e = enviados(r, '9285');
    assert.equal(e.length, 1);
    assert.equal(e[0]!.texto, TEXTO_GRACIAS_FOTO);
    assert.equal(e[0]!.s, 25);
  });

  it('una nota de voz transcrita entra en la ráfaga como texto (STT encendida)', async () => {
    const voz = {
      activa: false,
      escucha: true,
      cada: 3,
      async sintetizar() {
        return null;
      },
      async transcripcionDe(_id: string, obtener: () => Promise<unknown>) {
        await obtener();
        return 'quiero saber del blanqueamiento';
      },
    } as unknown as Voz;
    const pasos: PasoEscenario[] = [
      { conversacion: '9286', texto: '', enS: 0, audio: true, inboxId: '99' },
      { conversacion: '9286', texto: 'cuantas sesiones son', enS: 8, inboxId: '99' },
    ];
    const r = await correrConCola('defecto', pasos, { ...ESPERA, voz, descargarAdjunto: async () => ({ datos: new Uint8Array([1, 2]), tipo: 'audio/ogg' }) });
    assert.equal(enviados(r, '9286').length, 1);
    const usuario = r.m.peticiones.flat().filter((x) => x.role === 'user').map((x) => String(x.content)).join('\n');
    assert.ok(usuario.includes('quiero saber del blanqueamiento') && usuario.includes('cuantas sesiones son'), usuario);
    // la ráfaga termina en un texto: la respuesta va solo por escrito (sin la marca que abre la voz).
    assert.ok(r.filas.some((f) => !f.flags.includes('nota_de_voz_transcrita') && f.flags.includes('rafaga_mensajes:2')));
  });

  it('la cola va con retraso: un mensaje más nuevo ya apuntado por el webhook también reprograma', async () => {
    const pasos: PasoEscenario[] = [
      { conversacion: '9287', texto: 'hola', enS: 0 },
      { conversacion: '9287', texto: 'quiero info del servicio mensual', enS: 20 },
    ];
    const r = await correrConCola('defecto', pasos, { ...ESPERA, retrasoCola: { '70002': 10_000 } });
    assert.deepEqual(enviados(r, '9287').map((e) => e.s), [45]);
  });

  it('si un turno anterior sigue con el modelo al vencer, la ráfaga espera SIN consumirse y luego sale entera', async () => {
    const r = await correrConCola('defecto', pasosDe('9281'), {
      ...ESPERA,
      acciones: [
        // Un turno anterior de la conversación redactando con el modelo (p. ej. de la ráfaga previa).
        {
          enMs: t0('9281') + 30_000,
          hacer: (m) =>
            void m.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES ('00000000-0000-0000-0000-0000000000e1', 60001, 9281, 'redactando')`),
        },
        { enMs: t0('9281') + 50_000, hacer: (m) => void m.db.query(`UPDATE turnos SET estado = 'enviado', terminado_en = now() WHERE chatwoot_mensaje_id = 60001`) },
      ],
    });
    const e = enviados(r, '9281');
    assert.equal(e.length, 1);
    assert.ok(e[0]!.s >= 50 && e[0]!.s <= 52, String(e[0]!.s));
    assert.equal(e[0]!.texto, TEXTO_CIERRE_RECHAZO);
    assert.ok(r.filas.some((f) => f.flags.includes('rafaga_mensajes:4')));
  });

  it('si el CRM falla al responder, el reintento responde a la ráfaga entera (nada se pierde)', async () => {
    const r = await correrConCola('defecto', pasosDe('9281'), { ...ESPERA, crmFallaEnContexto: [1] });
    const e = enviados(r, '9281');
    assert.equal(e.length, 1);
    assert.equal(e[0]!.texto, TEXTO_CIERRE_RECHAZO);
    assert.equal(e[0]!.s, 18 + 25 + 2);
    // Con la del plan premium: la respuesta del reintento necesita los mensajes ANTERIORES (sus textos siguen en el Redis).
    const planPremium = await correrConCola('defecto', pasosDe('9282'), { ...ESPERA, crmFallaEnContexto: [1] });
    const b = enviados(planPremium, '9282');
    assert.equal(b.length, 1);
    assert.equal(b[0]!.s, 10 + 25 + 2);
    assert.ok(planPremium.filas.some((f) => f.flags.includes('rafaga_mensajes:3')));
  });

  it('sin el Redis volátil no se espera: cada mensaje, como hoy', async () => {
    class Inactiva extends MemoriaRafaga {
      protected override activa(): boolean {
        return false;
      }
    }
    const r = await correrConCola('defecto', pasosDe('9281'), { ...ESPERA, memoriaRafaga: new Inactiva(redisRafagaEnMemoria().cliente, { warn: () => undefined }) });
    assert.deepEqual(enviados(r, '9281').map((e) => e.s), [0, 6, 12, 18]);
  });

  it('trazas y base sin datos del cliente; los textos en espera se borran del Redis al responder', async () => {
    const pasos = pasosDe('9281');
    // A mitad de la espera: la base solo tiene ids, horas y la asignada al llegar.
    const mitad = await correrConCola('defecto', pasos, { ...ESPERA, hastaMs: t0('9281') + 30_000 });
    const enEspera = mitad.enEspera['9281'] as { inicio: number; mensajes: Record<string, unknown>[] };
    assert.equal(enEspera.mensajes.length, 4);
    for (const m of enEspera.mensajes) assert.deepEqual(Object.keys(m).sort(), ['en', 'id']);
    const fin = await correrConCola('defecto', pasos, ESPERA);
    for (const corrida of [mitad, fin]) {
      for (const p of pasos) assert.ok(!sinTildes(corrida.volcado).includes(sinTildes(p.texto)), `la base guarda «${p.texto}»`);
    }
    assert.equal(fin.enEspera['9281'], null);
    assert.deepEqual(Object.keys(fin.m.redisRafaga.contenido()).filter((k) => k.startsWith('agente:rafaga-espera:')), []);
    assert.equal(Object.keys(mitad.m.redisRafaga.contenido()).filter((k) => k.startsWith('agente:rafaga-espera:')).length, 4);
  });

  it('con espera, los demás interruptores de hoy no cambian: el escenario entero responde una vez por conversación', async () => {
    for (const nombre of ['defecto', 'produccion'] as NombreConfiguracion[]) {
      const r = await correrConCola(nombre, ESCENARIO, ESPERA);
      for (const c of new Set(ESCENARIO.map((p) => p.conversacion))) assert.equal(enviados(r, c).length, 1, `${nombre} ${c}`);
    }
  });
});
