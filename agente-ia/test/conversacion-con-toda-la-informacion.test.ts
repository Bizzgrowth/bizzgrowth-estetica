/**
 * (el cliente en la sede, por el equipo): «la idea del cliente es que el agente
 * de IA dé toda la información y toda la asesoría… el cliente se puso bravo porque le dijo que lo pasara a un
 * asesor». Medido en la conversación 325 de la bandeja 4: a «Quiero realizarme plan premium» el agente
 * respondió la frase neutra (PR-100 POR CONFIRMAR), dio dos veces la bienvenida y, a «Hablar con un asesor»,
 * pasó la conversación a personas sin ofrecer su ayuda.
 *
 * Contra los dobles del repo (PGlite, modelo en proceso, Chatwoot y CRM falsos) y el cerebro real.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Cerebro } from '../src/conocimiento/cerebro';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento, Fragmento } from '../src/conocimiento/conocimiento';
import { bloqueCerebro, plantillaPorConfirmar, RESPUESTA_NEUTRA, respuestaPorDefecto, textoModelo } from '../src/conocimiento/redaccion-cerebro';
import { AgenteLlm, pideDatosParaAgendar, TEXTO_DATOS_RECIBIDOS, TEXTO_QUE_TRATAMIENTO, type Redaccion } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { FLAG_PERSONA_OFRECIDA, TEXTO_PASO_A_PERSONA } from '../src/motor/reglas';
import { hablaDeTemaSensible, pidePersona } from '../src/motor/senales';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import { configuracionMaterial, configuracionPidePersona, configuracionPorConfirmar, type Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import { decidir, sinHolaInicial, type EstadoConversacion } from '../src/turnos/decidir';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';
import { fijarBase } from '../src/conocimiento/base-negocio';

Logger.overrideLogger(false);
const CARPETA = join(__dirname, '..', 'conocimiento', 'cerebro');
let base: Awaited<ReturnType<typeof basePGlite>>;
let servicio: CerebroAgente;
let cerebro: Cerebro;
const db = () => base.db as unknown as BaseDatos;
const sql = async <T = Record<string, unknown>>(texto: string, params: unknown[] = []) => (await base.db.query(texto, params)).rows as T[];

before(async () => {
  base = await basePGlite();
  servicio = new CerebroAgente(db(), { cerebro: 'encendido' } as Configuracion);
  servicio.carpeta = CARPETA;
  await servicio.onApplicationBootstrap();
  const c = servicio.disponible();
  assert.ok(c);
  cerebro = c;
});
after(async () => {
  await base.pg.close();
});

const ASESORIA = 300_000;
function contexto(): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Laura Pérez', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
function modelo(salida: string) {
  const sistemas: string[] = [];
  const puerto: PuertoModelo = {
    async completar(mensajes: MensajeModelo[]): Promise<RespuestaModelo> {
      sistemas.push(String(mensajes[0]?.content ?? ''));
      return { mensaje: { role: 'assistant', content: salida }, tokensEntrada: 100, tokensSalida: 20 };
    },
  };
  return { puerto, sistemas };
}
function agente(m: PuertoModelo, porConfirmar: 'neutra' | 'afirmar' | undefined, web: Fragmento[] = []) {
  const configuracion = {
    crm: { panelUrl: null },
    chatwoot: { equipoEscaladoId: null, usuariosTecnicos: [] },
    llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 10_000_000, turnosConversacion: 1000 },
    material: configuracionMaterial({}),
    ...(porConfirmar ? { porConfirmar } : {}),
  } as unknown as Configuracion;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const conocimiento = { buscar: async () => web } as unknown as Conocimiento;
  return new AgenteLlm(db(), configuracion, conocimiento, historial, m, servicio);
}
let conv = 129_000;
async function redactar(salida: string, texto: string, porConfirmar: 'neutra' | 'afirmar' | undefined, web: Fragmento[] = []): Promise<Redaccion & { sistema: string }> {
  conv += 1;
  const m = modelo(salida);
  const r = await agente(m.puerto, porConfirmar, web).redactar({ conversacionId: String(conv), texto, contexto: contexto(), respaldo: 'Texto del motor.' });
  return { ...r, sistema: m.sistemas[0] ?? '' };
}

/** Lo que diría una asesora con PR-100 (su texto modelo, sin «te comparto» ni el hueco del abono). */
const PLAN_PREMIUM =
  'El plan premium es una proteína purificada que relaja temporalmente los músculos responsables de las líneas de expresión, principalmente en la frente, el entrecejo y las patas de gallo. Para este servicio se requiere una asesoría con uno de nuestros profesionales, que tiene un costo de $300.000. ¿Te gustaría que te ayude a agendarla?';

describe('configuración', () => {
  it('por defecto, lo de antes (neutra, pasar); «afirmar» y «ofrecer» se aceptan; un valor raro hace fallar el arranque', () => {
    assert.equal(configuracionPorConfirmar({}), 'neutra');
    assert.equal(configuracionPorConfirmar({ AGENTE_CEREBRO_POR_CONFIRMAR: ' Afirmar ' }), 'afirmar');
    assert.throws(() => configuracionPorConfirmar({ AGENTE_CEREBRO_POR_CONFIRMAR: 'si' }), /neutra/);
    assert.equal(configuracionPidePersona({}), 'pasar');
    assert.equal(configuracionPidePersona({ AGENTE_PIDE_PERSONA: 'ofrecer' }), 'ofrecer');
    assert.throws(() => configuracionPidePersona({ AGENTE_PIDE_PERSONA: 'nunca' }), /pasar/);
  });
});

describe('toda la información (conversación 325: «Quiero realizarme plan premium»)', () => {
  const plantillaDe = (clave: string) => textoModelo(cerebro.preguntas.get(clave)?.respuesta ?? '', cerebro, { costoAsesoriaCop: ASESORIA });

  it('con «afirmar», una pieza principal VIGENTE la sigue redactando el modelo, igual que con «neutra» (Plan total)', async () => {
    const salida = 'El Plan total es un conjunto de servicios de plan integral que busca prevenir el envejecimiento y mejorar líneas de expresión, demoras, contornos, hidratación y luminosidad. ¿Te gustaría que te ayude a agendar tu asesoría?';
    const afirmando = await redactar(salida, 'Quiero información del Plan total', 'afirmar');
    const antes = await redactar(salida, 'Quiero información del Plan total', 'neutra');
    assert.equal(afirmando.texto, salida, `salió «${afirmando.texto}» (flags ${afirmando.flags.join(',')})`);
    assert.equal(afirmando.texto, antes.texto);
    assert.ok(!afirmando.flags.some((f) => f.startsWith('llm_plantilla')));
  });

  it('con «afirmar», el material de lo POR CONFIRMAR no sale (PR-100 pide MAT-031)', () => {
    const pieza = { clave: 'PR-100', tipo: 'pregunta', estado: 'POR CONFIRMAR', titulo: 'Plan premium', intenciones: ['informacion_tratamiento'], tratamientos: [], perfiles: [], momentos: [], material: ['MAT-031'], nombres: '', texto: '', botones: [] };
    const rec = { piezas: [pieza], senales: { intenciones: ['informacion_tratamiento'], tratamientos: [], tratamientosContexto: [], perfiles: [] } };
    const b = bloqueCerebro(rec as never, cerebro, { costoAsesoriaCop: ASESORIA, afirmarPorConfirmar: true });
    assert.deepEqual(b.material, []);
    assert.deepEqual(b.porConfirmar, [], 'sin marca para el equipo');
  });

});

describe('pedir un asesor', () => {
  const ESTADO: EstadoConversacion = { consentimiento: 'pendiente', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
  const decide = (texto: string, opciones: Parameters<typeof decidir>[5] = {}, previos: string[] = []) =>
    decidir(texto, 'pending', ESTADO, contexto(), previos, opciones);

  it('«asesoría» es pedir información, no una persona; «asesor», «asesora» y «asesores», sí', () => {
    for (const t of ['quiero una asesoría sobre plan premium', 'me pueden dar asesoria', 'necesito asesoría para plan avanzado']) assert.equal(pidePersona(t), false, t);
    for (const t of ['Hablar con un asesor', 'quiero una asesora', 'con alguno de los asesores', 'pásame con una asesora']) assert.equal(pidePersona(t), true, t);
  });

  it('AGN la primera vez que pide un asesor, pasa de inmediato aunque «ofrecer» esté encendido (se acaba el ofrecimiento)', () => {
    const d = decide('Hablar con un asesor', { ofrecerAntesDePasar: true });
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, 'pide_humano');
    assert.equal(d.respuesta, TEXTO_PASO_A_PERSONA);
    assert.ok(!d.flags.includes(FLAG_PERSONA_OFRECIDA));
  });

  it('si insiste (ya se le ofreció), o con «ofrecer» apagado, pasa a personas como antes', () => {
    for (const d of [decide('Hablar con un asesor'), decide('quiero hablar con un asesor', { ofrecerAntesDePasar: false })]) {
      assert.equal(d.escalar, true);
      assert.equal(d.motivo, 'pide_humano');
    }
  });

  it('un «sí» justo después del ofrecimiento la pasa a personas', () => {
    const d = decide('sí por favor', { ofrecerAntesDePasar: false, personaRecienOfrecida: true });
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, 'pide_humano');
  });

  it('justo después de TEXTO_IDENTIDAD («si prefieres, una persona del equipo te escribe»), pedir una persona la pasa', () => {
    for (const t of ['prefiero que me escriba una persona', 'sí', 'quiero hablar con un asesor']) {
      const d = decide(t, { ofrecerAntesDePasar: true }, ['¿eres un bot?']);
      assert.equal(d.escalar, true, t);
      assert.equal(d.motivo, 'pide_humano', t);
    }
  });

  it('tras el ofrecimiento, un acuse («ok gracias», «bueno», «listo») no la pasa a personas', () => {
    for (const t of ['ok gracias', 'bueno', 'listo']) {
      const d = decide(t, { ofrecerAntesDePasar: false, personaRecienOfrecida: true });
      assert.equal(d.escalar, false, t);
    }
  });

  it('con urgencia la pasa de inmediato, sin ofrecer nada', () => {
    const d = decide('es urgente, quiero hablar con una asesora ya', { ofrecerAntesDePasar: true });
    assert.equal(d.escalar, true);
  });

});

describe('el saludo no se repite (conversación 325)', () => {
  it('detrás de la presentación se quita la bienvenida del modelo, no la pregunta', () => {
    assert.equal(
      sinHolaInicial('Bienvenida a Negocio Ejemplo, es un gusto atenderte hoy 🌸 Cuéntame, ¿qué te gustaría mejorar o qué servicio te interesa?'),
      'Cuéntame, ¿qué te gustaría mejorar o qué servicio te interesa?',
    );
    assert.equal(sinHolaInicial('¡Hola! Bienvenida al negocio. ¿Qué tratamiento te interesa?'), '¿Qué tratamiento te interesa?');
    // Sin nombre del negocio ni «gusto», o si pregunta, se queda.
    assert.equal(sinHolaInicial('Bienvenida, ¿qué tratamiento te interesa?'), 'Bienvenida, ¿qué tratamiento te interesa?');
    // Un punto de abreviatura no cierra la frase: no se corta a medias (A10).
    for (const t of ['Bienvenida al negocio del profesional Ruiz, es un gusto. ¿Qué te interesa?', 'Bienvenido a Negocio Ejemplo ¿En qué te ayudo?']) {
      const sin = sinHolaInicial(t);
      assert.ok(sin === t || !/^(Elena|P\.S)/.test(sin), `«${t}» → «${sin}»`);
    }
    // Si solo era la bienvenida, no se deja vacía.
    assert.equal(sinHolaInicial('Bienvenida al negocio 🌸'), 'Bienvenida al negocio 🌸');
  });
});

describe('lo que dejó ver la conversación 326 (prueba en la sede, 10:52–11:03)', () => {
  it('la confirmación «Ya tengo tus datos» no cuenta como pedirlos: lo siguiente que escribe no se toma como datos (bucle)', () => {
    assert.equal(pideDatosParaAgendar(TEXTO_DATOS_RECIBIDOS), false);
    assert.equal(pideDatosParaAgendar('Dime qué día y franja (mañana o tarde) prefieres y a nombre de quién la agendamos.'), true);
  });

  it('«¿es un servicio doloroso?» es una pregunta general, no un síntoma; lo propio sigue siendo de salud', () => {
    for (const t of ['me surgen dudas sobre el servicio, es un servicios doloroso, me dan incapacidad si me realizo eso?', '¿es una aplicación dolorosa?', '¿son unas sesiones muy dolorosas?']) {
      assert.equal(hablaDeTemaSensible(t), false, t);
    }
    for (const t of ['la zona está dolorosa', 'me duele la frente desde la aplicación', 'tengo dolor después del servicio']) {
      assert.equal(hablaDeTemaSensible(t), true, t);
    }
  });

  it('la bienvenida del modelo que empieza con un emoji tampoco se repite', () => {
    assert.equal(
      sinHolaInicial('🌸 Bienvenido a Negocio Ejemplo, es un gusto atenderte. Cuéntame, ¿en qué servicio estás interesado o qué te gustaría mejorar?'),
      'Cuéntame, ¿en qué servicio estás interesado o qué te gustaría mejorar?',
    );
  });
});

describe('correcciones de A10b', () => {
  it('alta: un síntoma propio dicho como «proceso doloroso» sigue siendo de salud; la pregunta general, no', () => {
    for (const t of ['mi recuperación es un proceso doloroso', 'mi servicio postventa es un proceso doloroso', 'comer es un proceso doloroso desde la operación', 'abrir la boca es un proceso doloroso', 'respirar es un proceso doloroso', 'orinar es un proceso doloroso', 'cada sesión es una sesión dolorosa para mí']) {
      assert.equal(hablaDeTemaSensible(t), true, t);
    }
    for (const t of ['¿es un servicio doloroso?', 'el plan trimestral es una operación dolorosa?']) assert.equal(hablaDeTemaSensible(t), false, t);
  });

  it('tras el ofrecimiento, «ok sí», «bueno sí», «listo, sí», «ok dale» y «okay porfa» la pasan a personas', () => {
    const ESTADO: EstadoConversacion = { consentimiento: 'pendiente', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
    for (const t of ['ok sí', 'ok, sí por favor', 'bueno sí', 'listo, sí', 'ok dale', 'okay porfa']) {
      const d = decidir(t, 'pending', ESTADO, contexto(), [], { ofrecerAntesDePasar: false, personaRecienOfrecida: true });
      assert.equal(d.escalar, true, t);
    }
  });

  it('la bienvenida que termina en «-ión.» también se quita', () => {
    assert.equal(sinHolaInicial('Bienvenida al negocio, es un gusto ponernos a tu disposición. ¿Qué tratamiento te interesa?'), '¿Qué tratamiento te interesa?');
  });

});

describe('correcciones de A10c', () => {
  it('medio: a un cliente nueva nunca le sale el texto de recurrentes por una pieza general', async () => {
    for (const t of ['¿el plan trimestral sirve para afinar la cara?', '¿la hidratación facial sirve para la piel seca?', '¿los complementos sirven para la demoras?']) {
      const r = await redactar('Sí, claro. ¿Agendamos?', t, 'afirmar');
      assert.doesNotMatch(r.texto, /ya has estado con nosotros|según tu historia/, `${t}: salió «${r.texto}»`);
    }
  });

  it('bajo: el síntoma propio con varias palabras entre «mi» y el verbo, o «para mí», sigue siendo de salud', () => {
    for (const t of ['mi proceso de recuperación es un servicio doloroso', 'mi servicio postventa en casa es un servicio doloroso', 'mi nueva nariz es un servicio doloroso', 'para mí es un servicio doloroso', 'cada vez que me aplico es una aplicación dolorosa']) {
      assert.equal(hablaDeTemaSensible(t), true, t);
    }
    for (const t of ['¿es un servicio doloroso?', 'el plan trimestral es una operación dolorosa?']) assert.equal(hablaDeTemaSensible(t), false, t);
  });
});

describe('lo que se vio con clientes reales  (conversaciones 330 y 331)', () => {

});
