/**
 * ANUNCIO (conversación 816 de la bandeja 4): el cliente llegó tocando el anuncio «Plan de seguimiento Corporal
 * con soporte y proyección», escribió «Buen día» y «Si sra», y el agente le respondió «¿en qué te puedo ayudar?», sin
 * contexto. Medido ese día en producción: el referral estaba en `content_attributes.referral` del mensaje 7134 (en la
 * base, cadena JSON); la espera de la ráfaga (8 s) agrupó el 7134 con el 7135 y respondió el turno del 7135, redactado
 * por el modelo con la referencia «¿En qué te puedo ayudar? Si ya sabes qué servicio te interesa…».
 *
 * Cada regla tiene aquí una prueba que falla si se quita (ver «mutaciones» en el informe del frente). El texto del
 * anuncio es el de la 816 (publicidad del negocio); el `ctwa_clid`, el `source_id` y todo lo del cliente son
 * inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { base, bloqueBase } from '../src/conocimiento/base-negocio';
import { ChatwootBot } from '../src/integraciones/chatwoot';
import { instrucciones } from '../src/llm/agente-llm';
import { cifras } from '../src/llm/verificar-salida';
import type { MensajeModelo } from '../src/llm/cliente';
import type { Configuracion } from '../src/nucleo/configuracion';
import { normalizar } from '../src/motor/salida';
import {
  anuncioDeAtributos,
  anuncioParaElModelo,
  FLAG_ANUNCIO,
  FLAG_ANUNCIO_SALUDO,
  FLAG_ANUNCIO_SIN_MENCION,
  fraseDelAnuncio,
  interesDelAnuncio,
  leerAnuncioGuardado,
  mencionaElAnuncio,
  seccionAnuncio,
  sinTitularDelAnuncio,
  type Anuncio,
} from '../src/turnos/anuncio';
import { atributosConversacion, decidir, guiaParaElModelo, type EstadoConversacion } from '../src/turnos/decidir';
import { atributosDe, clasificar } from '../src/turnos/evento';
import { leerMensajesChatwoot } from '../src/turnos/historial-chatwoot';
import type { TrabajoTurno } from '../src/turnos/casos-turno';
import type { ContextoAgente } from '../src/comun/contratos';
import { ecoDeLaGuia } from './apoyo';
import { correrConCola, INICIO_MS, montar, type Montaje } from './e-buf-escenario';

// ─── El anuncio de la 816 ────────────────────────────────────────────────────────────────────────────────────────

const TITULAR = 'Plan de seguimiento Corporal con soporte y proyección';
const CUERPO = [
  '📍la ciudad | Calle 1 #2-3',
  '',
  'La firmeza y la arquitectura del cuerpo requieren estructura interna. Complemento de colágeno corporal es el estándar de oro para devolver el soporte, la proyección y la densidad natural a la zona glútea. Al actuar como un complemento de colágeno de alta precisión, cada sesión incrementa progresivamente la elasticidad y la definición del contorno, logrando un perfil proyectado, uniforme y visiblemente tonificado. En Negocio Ejemplo abordamos cada proyecto con criterio y precisión técnica, garantizando un resultado elegante y duradero. Agenda tu asesoría especializada y rediseña tu silueta con respaldo experto.',
].join('\n');
const BIENVENIDA = 'Hola, ✨ Qué gusto saludarte. 😉 Cuéntame,\nVeo que estás interesada en nuestro protocolo de plan de seguimiento con colágeno para glúteos (firmeza y soporte corporal).';
/** Inventados: el clic del cliente (nunca puede salir) y el id del anuncio. */
const CLID = 'ARAkLmCTWACLIDsintetico0816xyz';
const ID = '120200000000000816';
const REFERRAL = {
  body: CUERPO,
  ctwa_clid: CLID,
  headline: TITULAR,
  media_type: 'video',
  source_id: ID,
  source_type: 'ad',
  source_url: 'https://fb.me/cZtWfZ0l2',
  thumbnail_url: `https://scontent.example/t.jpg?clid=${CLID}`,
  video_url: 'https://video.example/v.mp4',
  welcome_message: { text: BIENVENIDA },
};
const ESPERADO: Anuncio = { titular: TITULAR, texto: CUERPO, bienvenida: BIENVENIDA, id: ID, url: 'https://fb.me/cZtWfZ0l2', tipo: 'ad', medio: 'video' };
const ANUNCIO_816 = leerAnuncioGuardado(ESPERADO)!;

/** Lo que manda Chatwoot 4.17.1 al agent bot (`Message#webhook_data`), con `content_attributes` como venga. */
function evento(conversacion: string, mensajeId: number, texto: string, contentAttributes: unknown = {}) {
  return {
    event: 'message_created',
    id: mensajeId,
    content: texto,
    message_type: 'incoming',
    private: false,
    created_at: new Date(INICIO_MS).toISOString(),
    content_attributes: contentAttributes,
    conversation: { id: Number(conversacion), status: 'pending', labels: [] },
    inbox: { id: 4 },
    sender: { id: 77, name: 'Persona', phone_number: '+570000000000', type: 'contact' },
  };
}
function trabajoDe(cuerpo: unknown): TrabajoTurno {
  const c = clasificar(cuerpo);
  assert.equal(c.tipo, 'turno');
  return (c as { trabajo: TrabajoTurno }).trabajo;
}

const NUEVA: EstadoConversacion = { consentimiento: 'pendiente', identificada: false, insistenciasPrecio: 0, estado: 'bot' };
const CTX: ContextoAgente = {
  cuentaId: 'c1',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const conCerebro = { cerebro: true, saludo: { asesoras: true } };

const enviados = (m: Montaje, conversacion: string) => m.llamadas.filter((l) => l.metodo === 'enviar' && l.conversacion === conversacion).map((l) => String(l.args[0]));
const atributosEscritos = (m: Montaje, conversacion: string) => m.llamadas.filter((l) => l.metodo === 'atributos' && l.conversacion === conversacion).map((l) => l.args[0] as Record<string, string | null>);
const sql = async (m: Montaje, texto: string, parametros: unknown[] = []) =>
  (await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(texto, parametros)).rows;
const flagsDe = async (m: Montaje, mensajeId: string) => ((await sql(m, `SELECT flags FROM turnos WHERE chatwoot_mensaje_id = $1`, [mensajeId]))[0]?.['flags'] as string[]) ?? [];
const sistema = (mensajes: readonly MensajeModelo[]) => String(mensajes.find((x) => x.role === 'system')?.content ?? '');
const conTokenLectura = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'token-lectura' } };

/** Captura todo lo que se escribe en el log (Nest Logger) mientras corre `hacer`. */
async function conLog<T>(hacer: () => Promise<T>): Promise<{ resultado: T; log: string }> {
  const lineas: string[] = [];
  const anotar = (...a: unknown[]) => void lineas.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  Logger.overrideLogger({ log: anotar, warn: anotar, error: anotar, debug: anotar, verbose: anotar, fatal: anotar });
  try {
    return { resultado: await hacer(), log: lineas.join('\n') };
  } finally {
    Logger.overrideLogger(false);
  }
}

// ─── 1. Extracción ───────────────────────────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · extracción del referral (webhook y API de Chatwoot 4.17.1)', () => {
  it('webhook con content_attributes como OBJETO: el anuncio entero, sin ctwa_clid ni los enlaces del CDN', () => {
    const t = trabajoDe(evento('816', 7134, 'Buen día', { referral: REFERRAL }));
    assert.deepEqual(t.anuncio, ESPERADO);
    assert.ok(!JSON.stringify(t).includes(CLID), 'el trabajo que se encola no lleva el clic');
    assert.ok(!JSON.stringify(t).includes('scontent') && !JSON.stringify(t).includes('video.example'));
  });

  it('webhook con content_attributes como TEXTO (como lo guarda Chatwoot; también dos veces codificado): el mismo anuncio', () => {
    const una = JSON.stringify({ referral: REFERRAL });
    assert.deepEqual(trabajoDe(evento('816', 7134, 'Buen día', una)).anuncio, ESPERADO);
    assert.deepEqual(trabajoDe(evento('816', 7134, 'Buen día', JSON.stringify(una))).anuncio, ESPERADO);
    // El referral mismo en texto (otra forma posible).
    assert.deepEqual(trabajoDe(evento('816', 7134, 'Buen día', { referral: JSON.stringify(REFERRAL) })).anuncio, ESPERADO);
  });

  it('sin referral (o con uno vacío o ilegible): el trabajo no lleva anuncio (como hoy)', () => {
    for (const ca of [{}, { in_reply_to: 3 }, '{"referral":{}}', '{malo', { referral: { ctwa_clid: CLID } }, null]) {
      assert.ok(!('anuncio' in trabajoDe(evento('816', 7135, 'Si sra', ca))), JSON.stringify(ca));
    }
  });

  it('API (GET …/messages): objeto o texto; solo de un entrante', () => {
    const lote = leerMensajesChatwoot({
      payload: [
        { id: 7134, message_type: 0, content: 'Buen día', created_at: 1, content_attributes: { referral: REFERRAL } },
        { id: 7135, message_type: 0, content: 'Si sra', created_at: 2, content_attributes: JSON.stringify({ referral: REFERRAL }) },
        { id: 7136, message_type: 1, content: 'Hola', created_at: 3, content_attributes: { referral: REFERRAL } },
        { id: 7137, message_type: 0, content: 'otro', created_at: 4, content_attributes: {} },
      ],
    });
    assert.deepEqual(lote.map((m) => m.anuncio ?? null), [ESPERADO, ESPERADO, null, null]);
    assert.ok(!JSON.stringify(lote).includes(CLID));
  });

  it('ChatwootBot.anuncioDelHistorial: GET …/messages?after=0 con el token de lectura, el primer entrante con anuncio; sin token, nada', async () => {
    const pedidos: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      pedidos.push(`${init?.method ?? 'GET'} ${String(url)} ${(init?.headers as Record<string, string>)['api_access_token']}`);
      const payload = [
        { id: 9001, message_type: 1, content: 'plantilla', created_at: 1, content_attributes: { referral: { headline: 'saliente' } } },
        { id: 9002, message_type: 0, content: 'Buen día', created_at: 2, content_attributes: JSON.stringify({ referral: REFERRAL }) },
      ];
      return new Response(JSON.stringify({ payload }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const bot = (tokenLectura: string | null) => new ChatwootBot({ chatwoot: { url: 'http://chatwoot.test', cuentaId: '1', tokenBot: 'token-del-bot', tokenLectura } } as unknown as Configuracion);
      assert.deepEqual(await bot('token-lectura').anuncioDelHistorial('816', 1_500), ESPERADO);
      assert.deepEqual(pedidos, ['GET http://chatwoot.test/api/v1/accounts/1/conversations/816/messages?after=0 token-lectura']);
      assert.equal(await bot(null).anuncioDelHistorial('816', 1_500), null);
      assert.equal(pedidos.length, 1, 'sin token no se pide nada');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('atributosDe (evento.ts) sigue leyendo igual: objeto, texto, dos veces codificado, ilegible', () => {
    assert.deepEqual(atributosDe({ a: 1 }), { a: 1 });
    assert.deepEqual(atributosDe('{"a":1}'), { a: 1 });
    assert.deepEqual(atributosDe(JSON.stringify('{"a":1}')), { a: 1 });
    assert.deepEqual(atributosDe('{malo'), {});
    assert.deepEqual(atributosDe([1]), {});
  });
});

// ─── 2. ctwa_clid ────────────────────────────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · el ctwa_clid nunca llega al modelo, a los logs, a la base ni a Chatwoot', () => {
  it('de punta a punta, desde el cuerpo del webhook: ni en lo que recibe el modelo, ni en el log, ni en la base, ni en las llamadas', async () => {
    const m = await montar('produccion', { modelo: (x) => ecoDeLaGuia(x) });
    try {
      const { log } = await conLog(async () => {
        await m.casos.procesar(trabajoDe(evento('9816', 97_134, 'Buen día', JSON.stringify({ referral: REFERRAL }))));
        await m.casos.procesar(trabajoDe(evento('9816', 97_135, '¿Y cuántas sesiones son?')));
      });
      assert.ok(m.peticiones.length >= 2, 'el modelo redactó los dos turnos');
      assert.ok(sistema(m.peticiones[0]!).includes('ANUNCIO DE ORIGEN'), 'el anuncio sí llegó al modelo');
      assert.ok(!JSON.stringify(m.peticiones).includes(CLID), 'el modelo no ve el clic');
      assert.ok(!log.includes(CLID), 'el log no lo lleva');
      assert.ok(!JSON.stringify(m.llamadas).includes(CLID), 'Chatwoot no lo recibe');
      const volcado = JSON.stringify([await sql(m, 'SELECT * FROM conversaciones'), await sql(m, 'SELECT * FROM turnos')]);
      assert.ok(volcado.includes(ID), 'la base guarda el anuncio');
      assert.ok(!volcado.includes(CLID), 'la base no guarda el clic');
    } finally {
      await m.cerrar();
    }
  });
});

// ─── 3. Persistencia entre turnos ────────────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · persistencia entre turnos (el referral solo viene en el primer mensaje)', () => {

  it('816 con la ráfaga de producción (8 s): el 7134 (con el referral) se agrupa y responde el 7135, con el anuncio', async () => {
    const r = await correrConCola(
      'produccion',
      [
        { conversacion: '9816', texto: 'Buen día', enS: 0, anuncio: ANUNCIO_816 },
        { conversacion: '9816', texto: 'Si sra', enS: 2 },
      ],
      { extra: { rafaga: { esperaMs: 8_000, topeMs: 90_000 } }, modelo: (x) => ecoDeLaGuia(x) },
    );
    assert.deepEqual(r.filas.map((f) => [f.estado, f.motivo]), [['omitido', 'rafaga_agrupada'], ['enviado', null]]);
    const respondio = r.filas[1]!;
    assert.ok(respondio.flags.includes(FLAG_ANUNCIO) && respondio.flags.includes(FLAG_ANUNCIO_SALUDO), respondio.flags.join(','));
    assert.ok(sistema(r.m.peticiones[0]!).includes('ANUNCIO DE ORIGEN'));
    assert.match(normalizar(enviados(r.m, '9816')[0] ?? ''), /plan de seguimiento corporal/);
  });

  it('una conversación que ya existía sin él: se busca UNA vez en el historial de Chatwoot y se guarda', async () => {
    let busquedas = 0;
    const m = await montar('produccion', { extra: conTokenLectura, modelo: (x) => ecoDeLaGuia(x), anuncioDelHistorial: async () => ((busquedas += 1), ANUNCIO_816) });
    try {
      await m.casos.procesar(trabajoDe(evento('9818', 97_301, 'Buen día')));
      await m.casos.procesar(trabajoDe(evento('9818', 97_302, 'Si')));
      assert.equal(busquedas, 1, 'una sola vez');
      assert.ok(sistema(m.peticiones[0]!).includes(`Titular: «${TITULAR}»`), 'ya en el primer turno');
      assert.deepEqual((await sql(m, `SELECT anuncio FROM conversaciones WHERE chatwoot_conversacion_id = 9818`))[0]?.['anuncio'], ESPERADO);
    } finally {
      await m.cerrar();
    }
  });

  it('si no hay anuncio en el historial, no se vuelve a buscar; si la búsqueda falla, se intenta en el turno siguiente', async () => {
    let n = 0;
    const m = await montar('produccion', { extra: conTokenLectura, anuncioDelHistorial: async () => (++n === 1 ? Promise.reject(new Error('plazo')) : null) });
    try {
      for (const [i, texto] of ['Hola', 'Quiero info', 'Gracias'].entries()) await m.casos.procesar(trabajoDe(evento('9819', 97_401 + i, texto)));
      assert.equal(n, 2, 'falló, se reintentó una vez y dijo que no hay: ya no se busca');
      const [fila] = await sql(m, `SELECT anuncio, anuncio_buscado FROM conversaciones WHERE chatwoot_conversacion_id = 9819`);
      assert.deepEqual([fila?.['anuncio'] ?? null, fila?.['anuncio_buscado']], [null, true]);
    } finally {
      await m.cerrar();
    }
  });

  it('sin el token de lectura no se busca (el puerto no se llama)', async () => {
    let n = 0;
    const m = await montar('produccion', { anuncioDelHistorial: async () => ((n += 1), ANUNCIO_816) });
    try {
      await m.casos.procesar(trabajoDe(evento('9820', 97_501, 'Hola')));
      assert.equal(n, 0);
    } finally {
      await m.cerrar();
    }
  });
});

// ─── 4. La respuesta al «Buen día» de la 816 ─────────────────────────────────────────────────────────────────────

describe('ANUNCIO · la respuesta al «Buen día» de la 816 nombra el plan de seguimiento', () => {
  const SALUDO_GENERICO = '¡Buenos días! Te damos la bienvenida a Negocio Ejemplo 🌸\n\nCuéntame, ¿en qué te puedo ayudar? Si ya tienes en mente algún servicio, con gusto te oriento.';

  it('el modelo recibe la sección ANUNCIO DE ORIGEN y la guía del anuncio; si redacta con la referencia, la nombra', async () => {
    const m = await montar('produccion', { modelo: (x) => ecoDeLaGuia(x) });
    try {
      await m.casos.procesar(trabajoDe(evento('9821', 97_601, 'Buen día\nSi sra', { referral: REFERRAL })));
      const s = sistema(m.peticiones[0]!);
      assert.ok(s.includes(seccionAnuncio(anuncioParaElModelo(ANUNCIO_816)!)), 'la sección exacta');
      const guia = s.indexOf('GUÍA DEL TURNO (lo que ya decidió');
      assert.ok(guia > 0 && s.indexOf('ANUNCIO DE ORIGEN (') < guia, 'antes de la guía');
      assert.match(s, /Llegó tocando el anuncio del negocio \(ANUNCIO DE ORIGEN\) y en este mensaje solo saluda o asiente/);
      assert.match(s, /Referencia aprobada[^\n]*«[\s\S]*Veo que te interesa «Plan de seguimiento Corporal con soporte y proyección» 🌸/);
      assert.ok(!/¿En qué te puedo ayudar\?/.test(s.slice(guia)), 'la referencia ya no es «¿En qué te puedo ayudar?»');
      const [texto] = enviados(m, '9821');
      assert.match(normalizar(texto ?? ''), /plan de seguimiento corporal/);
      assert.ok(!/gratis/i.test(texto ?? ''));
      assert.deepEqual(cifras(texto ?? ''), [], 'sin precios');
    } finally {
      await m.cerrar();
    }
  });

  it('verificador: si el modelo responde el saludo genérico sin nombrar el anuncio, sale la respuesta del motor con la frase del anuncio', async () => {
    const m = await montar('produccion', { modelo: () => SALUDO_GENERICO });
    try {
      await m.casos.procesar(trabajoDe(evento('9822', 97_701, 'Buen día\nSi sra', { referral: REFERRAL })));
      const [texto] = enviados(m, '9822');
      assert.ok(texto?.includes('Veo que te interesa «Plan de seguimiento Corporal con soporte y proyección» 🌸 ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?'), texto);
      assert.match(texto ?? '', /^¡Buenos días!/);
      assert.match(texto ?? '', /Al escribir por este chat se acepta la política de datos de/, 'con el aviso de datos del primer mensaje');
      assert.ok(!texto?.includes('¿en qué te puedo ayudar?'));
      const flags = await flagsDe(m, '97701');
      assert.ok(flags.includes(FLAG_ANUNCIO_SIN_MENCION) && flags.includes('modo:modelo'), flags.join(','));
    } finally {
      await m.cerrar();
    }
  });

  it('si el modelo ya nombra el anuncio, sale lo suyo (el verificador no lo toca)', async () => {
    const propio = '¡Buenos días! 🌸 Qué bueno que te interese el plan de seguimiento corporal. ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?';
    const m = await montar('produccion', { modelo: () => propio });
    try {
      await m.casos.procesar(trabajoDe(evento('9823', 97_801, 'Buen día\nSi sra', { referral: REFERRAL })));
      const [texto] = enviados(m, '9823');
      assert.ok(texto?.startsWith('¡Buenos días! 🌸 Qué bueno que te interese el plan de seguimiento corporal.'), texto);
      assert.ok(!(await flagsDe(m, '97801')).includes(FLAG_ANUNCIO_SIN_MENCION));
    } finally {
      await m.cerrar();
    }
  });

  it('decidir: solo el primer mensaje que saluda o asiente; no si pregunta, nombra un servicio, ya está identificada, una asesora escribió o pide una persona', () => {
    const frase = fraseDelAnuncio(ANUNCIO_816);
    const con = (texto: string, extra: Record<string, unknown> = {}, actual = NUEVA) => decidir(texto, 'pending', actual, CTX, [], { ...conCerebro, fraseAnuncio: frase, ...extra });
    for (const t of ['Buen día', 'Hola', 'Si sra', 'Info', 'Me interesa']) {
      const d = con(t);
      assert.ok(d.flags.includes(FLAG_ANUNCIO_SALUDO), t);
      assert.ok(d.respuesta?.includes(frase!), t);
    }
    assert.ok(!con('¿Cuánto cuesta?').flags.includes(FLAG_ANUNCIO_SALUDO), 'pregunta');
    assert.ok(!con('Hola, quiero info del plan premium').flags.includes(FLAG_ANUNCIO_SALUDO), 'nombra un servicio');
    assert.ok(!con('Buen día', {}, { ...NUEVA, identificada: true }).flags.includes(FLAG_ANUNCIO_SALUDO), 'ya identificada');
    // Auditoría (mutación M4): sin `!actual.identificada`, «Si sra» u «Ok» a mitad de conversación llevaban el flag.
    for (const t of ['Si sra', 'Ok']) assert.ok(!con(t, {}, { ...NUEVA, identificada: true }).flags.includes(FLAG_ANUNCIO_SALUDO), `ya identificada: ${t}`);
    assert.ok(!con('Buen día', { asesoraEscribio: true }).flags.includes(FLAG_ANUNCIO_SALUDO), 'una asesora ya escribió');
    assert.ok(!con('Quiero hablar con una persona').flags.includes(FLAG_ANUNCIO_SALUDO), 'pide una persona');
    // La guía del modelo lo dice y, aunque la regla sea el respaldo, pasa la referencia con la frase.
    const guia = guiaParaElModelo(con('Si sra'), true);
    assert.match(guia, /Llegó tocando el anuncio del negocio/);
    assert.ok(guia.includes(frase!));
  });

  it('la frase: sin «gratis» ni precios; no hay frase si el anuncio no nombra un servicio o trae una promoción', () => {
    const frase = fraseDelAnuncio(ANUNCIO_816)!;
    assert.equal(frase, 'Veo que te interesa «Plan de seguimiento Corporal con soporte y proyección» 🌸 ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?');
    assert.ok(!/gratis/i.test(frase) && cifras(frase).length === 0);
    const otro = (titular: string, texto: string | null = null) => fraseDelAnuncio({ ...ANUNCIO_816, titular, texto });
    assert.equal(otro('Asesoría gratis de plan premium'), null, 'promoción');
    assert.equal(otro('Plan premium a $500.000'), null, 'precio');
    assert.equal(otro('Plan premium 50% off'), null, 'descuento');
    // Lo que el filtro de la base deja pasar y solo la verificación de la salida rechaza (dinero sin separador de miles o en letras).
    assert.equal(otro('Plan premium desde $500'), null, 'precio que solo ve la verificación');
    assert.equal(otro('Plan premium por quinientos mil pesos'), null, 'precio en letras');
    assert.equal(otro('Conoce nuestro negocio en la ciudad del negocio'), null, 'no nombra un servicio: el titular solo como contexto');
    assert.equal(otro('x'.repeat(91) + ' plan premium'), null, 'largo');
    assert.ok(otro('Plan premium para líneas de expresión'));
  });
});

// ─── 5. El interés ───────────────────────────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · interés y fichas que casan con el anuncio de la 816', () => {
  it('interés: complementos, tratamientos corporales y Alfavit (en orden con el área; en el de la tabla sin ella)', () => {
    assert.deepEqual(interesDelAnuncio(ANUNCIO_816, true), ['complementos', 'tratamientos-corporales', 'alfavit']);
    assert.deepEqual(interesDelAnuncio(ANUNCIO_816, false), ['alfavit', 'complementos', 'tratamientos-corporales']);
    assert.deepEqual(interesDelAnuncio({ ...ANUNCIO_816, titular: 'Conoce nuestro negocio', texto: 'Agenda tu cita' }, true), [], 'si nada casa, ninguno');
  });

  it('atributosConversacion: anuncio y anuncio_id solo con anuncio; sin él, lo de siempre', () => {
    const p = { tipo: 'lead' as const, id: 'x' };
    assert.deepEqual(atributosConversacion(p, 'pendiente', null, [], null, { titular: TITULAR, id: ID }), { tipo_contacto: 'Lead', consentimiento_datos: 'pendiente', anuncio: TITULAR, anuncio_id: ID });
    assert.deepEqual(atributosConversacion(p, 'pendiente', null, [], null, null), atributosConversacion(p, 'pendiente', null));
  });
});

describe('ANUNCIO · auditoría: promesas del anuncio, titular y frase', () => {
  it('N-1: si el modelo copia la promesa del anuncio de la 816 en el primer mensaje, no sale', async () => {
    const copias = [
      '¡Buenos días! 🌸 Con el plan de seguimiento corporal, cada sesión incrementa progresivamente la elasticidad y la definición del contorno, logrando un perfil proyectado, uniforme y visiblemente tonificado. ¿Te cuento cómo funciona?',
      '¡Buenos días! 🌸 El plan de seguimiento corporal es el estándar de oro para la zona glútea. ¿Te cuento cómo funciona?',
      '¡Buenos días! 🌸 Con el plan de seguimiento corporal te garantizamos un resultado elegante y duradero. ¿Te cuento cómo funciona?',
    ];
    for (const [i, copia] of copias.entries()) {
      const m = await montar('produccion', { modelo: () => copia });
      try {
        await m.casos.procesar(trabajoDe(evento(String(9830 + i), 98_500 + i, 'Buen día\nSi sra', { referral: REFERRAL })));
        const [texto] = enviados(m, String(9830 + i));
        assert.ok(texto && !/incrementa progresivamente|estándar de oro|garantizamos/.test(texto), texto);
      } finally {
        await m.cerrar();
      }
    }
  });

  it('N-2: el titular (en la referencia de la guía) no entra en lo publicado para la verificación', () => {
    const guia = guiaParaElModelo(decidir('Hola', 'pending', NUEVA, CTX, [], { ...conCerebro, fraseAnuncio: fraseDelAnuncio(ANUNCIO_816) }), true);
    assert.ok(guia.includes('«' + TITULAR + '»'), 'el modelo sí lo ve en la referencia');
    assert.ok(!sinTitularDelAnuncio(guia).includes(TITULAR) && sinTitularDelAnuncio(guia).includes('Veo que te interesa'));
  });

  it('N-1: tampoco en el segundo turno', async () => {
    let n = 0;
    const m = await montar('produccion', { modelo: (x) => (++n === 1 ? ecoDeLaGuia(x) : 'Sí 🌸 Con el plan de seguimiento corporal rediseña tu silueta con respaldo experto. ¿Agendamos tu asesoría?') });
    try {
      await m.casos.procesar(trabajoDe(evento('9836', 98_701, 'Buen día', { referral: REFERRAL })));
      await m.casos.procesar(trabajoDe(evento('9836', 98_702, '¿Y sí funciona?')));
      const texto = enviados(m, '9836')[1];
      assert.ok(texto && !/rediseña tu silueta/.test(texto), texto);
    } finally {
      await m.cerrar();
    }
  });

  it('N-3: la frase no sale con una pregunta, sin letras, con un reclamo ni si el titular no nombra el servicio', () => {
    const otro = (titular: string) => fraseDelAnuncio({ ...ANUNCIO_816, titular, texto: 'Aplicamos plan premium.' });
    for (const t of ['¿Quieres rejuvenecer con plan premium?', '✨✨✨', 'Plan premium seguro y sin dolor', 'Así te verás en tu boda', 'Octubre con beneficios para plan premium']) assert.equal(otro(t), null, t);
    assert.equal(otro('¡Plan premium preventivo!'), 'Veo que te interesa «Plan premium preventivo» 🌸 ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?');
    assert.ok(fraseDelAnuncio(ANUNCIO_816));
  });

  it('DIAG-P4: con los alias de peso, la frase tampoco repite reclamos de peso, medidas ni sesiones', () => {
    const otro = (titular: string) => fraseDelAnuncio({ ...ANUNCIO_816, titular, texto: 'Agenda tu asesoría.' });
    for (const t of ['Bajar medidas en 3 sesiones', 'Sobrepeso', 'Baja 5 kilos', 'Baja dos tallas']) assert.equal(otro(t), null, t);
    // El tema corporal sin reclamo sigue teniendo su frase.
    assert.equal(otro('Deltacel corporal'), 'Veo que te interesa «Deltacel corporal» 🌸 ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?');
  });

  it('N-7: un 4xx de Chatwoot no se vuelve a pedir en cada turno', async () => {
    let n = 0;
    const m = await montar('produccion', { extra: conTokenLectura, anuncioDelHistorial: async () => ((n += 1), Promise.reject(Object.assign(new Error('401'), { estado: 401 }))) });
    try {
      for (const [i, texto] of ['Hola', 'Quiero info', 'Gracias'].entries()) await m.casos.procesar(trabajoDe(evento('9835', 98_601 + i, texto)));
      assert.equal(n, 1);
    } finally {
      await m.cerrar();
    }
  });

  it('N-10: la url del anuncio se guarda sin query', () => {
    assert.equal(anuncioDeAtributos({ referral: { ...REFERRAL, source_url: `https://fb.me/x?ctwa_clid=${CLID}` } })?.url, 'https://fb.me/x');
  });

  it('N-11: «soporte» o «proyecto» en un saludo genérico no cuentan como nombrar el anuncio', () => {
    assert.equal(mencionaElAnuncio('¡Buenos días! ¿En qué te puedo ayudar? Te damos soporte por este chat.', ANUNCIO_816), false);
    assert.equal(mencionaElAnuncio('¡Buenos días! ¿En qué te puedo ayudar con tu proyecto?', ANUNCIO_816), false);
  });
});

// ─── 7. Sin anuncio, todo igual ──────────────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · sin anuncio, todo igual que hoy', () => {
  it('decidir: sin frase del anuncio (ausente, null o undefined), la misma decisión', () => {
    for (const t of ['Buen día', 'Si sra', 'Hola, quiero info del plan premium', '¿Cuánto cuesta?', 'tengo 15 años']) {
      const base = decidir(t, 'pending', NUEVA, CTX, [], conCerebro);
      assert.deepEqual(decidir(t, 'pending', NUEVA, CTX, [], { ...conCerebro, fraseAnuncio: null }), base, t);
      assert.deepEqual(decidir(t, 'pending', NUEVA, CTX, [], { ...conCerebro, fraseAnuncio: undefined }), base, t);
      assert.ok(!base.flags.some((f) => f.startsWith('anuncio')), t);
    }
    // La referencia de hoy para «Buen día» (la que copió el modelo en la 816). Q1: del primer paso, solo la
    // bienvenida (sin «¿En qué te puedo ayudar? Si ya sabes qué servicio te interesa…»).
    const guiaBuenDia = guiaParaElModelo(decidir('Buen día', 'pending', NUEVA, CTX, [], conCerebro), true);
    assert.match(guiaBuenDia, /«Te damos la bienvenida a Negocio Ejemplo\.»/);
    assert.doesNotMatch(guiaBuenDia, /Si ya sabes qué servicio te interesa/);
  });

  it('instrucciones del modelo: sin anuncio, idénticas a las de antes', () => {
    const ctx = { ...CTX, persona: { ...CTX.persona } };
    assert.equal(instrucciones(ctx, [], false, 'BASE', { base: true, guia: 'g' }), instrucciones(ctx, [], false, 'BASE', { base: true, guia: 'g', anuncio: null }));
    assert.ok(!instrucciones(ctx, [], false, 'BASE', { base: true, guia: 'g' }).includes('ANUNCIO DE ORIGEN'));
  });
});

// ─── 8. Lo que ve el modelo del anuncio ──────────────────────────────────────────────────────────────────────────

describe('ANUNCIO · lo que ve el modelo: filtrado y nunca como información publicada', () => {
  it('sin «garantizando», «estándar de oro», promociones, precios ni enlaces', () => {
    const m = anuncioParaElModelo({ ...ANUNCIO_816, texto: `${CUERPO}\nAsesoría gratis esta semana. Plan premium desde $500.000. Más en https://x.example` })!;
    const texto = normalizar(m.texto ?? '');
    for (const prohibido of ['garantiz', 'estandar de oro', 'gratis', '500.000', 'https']) assert.ok(!texto.includes(prohibido), prohibido);
    assert.match(texto, /la firmeza y la arquitectura del cuerpo requieren estructura interna/, 'lo demás queda');
    // Auditoría N-1: la frase de «visiblemente tonificado» (promesa de resultado) ya no llega al modelo.
    assert.ok(!texto.includes('visiblemente') && !texto.includes('incrementa progresivamente'));
    assert.equal(m.titular, TITULAR);
  });

  it('agente-llm: el texto del anuncio no cuenta como publicado para la verificación (una cifra del anuncio se sigue rechazando)', async () => {
    // El modelo ve la cifra en el anuncio (no es dinero: pasa el filtro) y la repite; la verificación la rechaza como
    // `cifra_no_publicada` porque el anuncio no es la BASE. Si el anuncio entrara en lo publicado, saldría.
    const anuncio = { ...ANUNCIO_816, texto: `${CUERPO}\nMás de 1.500 clientes nos recomiendan.` };
    const m = await montar('produccion', { modelo: () => 'Más de 1.500 clientes nos recomiendan el plan de seguimiento corporal 🌸 ¿Te cuento cómo funciona?' });
    try {
      await m.casos.procesar({ ...trabajoDe(evento('9828', 98_301, 'Buen día')), anuncio });
      assert.ok(sistema(m.peticiones[0]!).includes('1.500 clientes'), 'el modelo sí lo vio');
      const [texto] = enviados(m, '9828');
      assert.ok(texto && !texto.includes('1.500'), texto);
      assert.ok((await flagsDe(m, '98301')).some((f) => f.includes('cifra_no_publicada')));
    } finally {
      await m.cerrar();
    }
  });
});
