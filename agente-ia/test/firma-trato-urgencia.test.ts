/**
 * Sandbox (f1107b98, casos 06, 07 y 08): comportamientos del agente con IA (`AGENTE_CEREBRO=herramientas`), de
 * punta a punta con CasosTurno (PGlite) y un modelo FALSO que hace lo que haría un modelo razonable con el ESTADO:
 *  1. la identificación y el aviso de datos van solo en el primer mensaje (o al volver tras un tiempo largo), nunca
 *     repetidos en una crisis o una urgencia, y sin un emoji en esos mensajes;
 *  2. el trato vigente (el tono del CRM) va en el ESTADO de cada turno y el prompt manda seguirlo aunque el historial vaya en
 *     otro trato;
 *  3. con una urgencia en curso no se ofrece ni se confirma un servicio: el modelo lo declara (`ofreceServicio`), el código lo
 *     rechaza y las herramientas de la agenda no ofrecen cupos.
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { URGENCIA_SIN_AGENDA } from '../src/cerebro/herramientas';
import { lineaTratoVigente, tonoVigente } from '../src/cerebro/instrucciones';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type EntradaHistorial } from '../src/llm/historial';
import { CONFIGURACION_IA_POR_DEFECTO, type ConfiguracionIaEfectiva } from '../src/nucleo/config-ia';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AVISO_DATOS } from '../src/motor/negocio';
import { sinEmojis } from '../src/turnos/formato';
import { conIdentificacion, LINEA_IDENTIFICACION, seIdentifica, textoDeIdentificacion } from '../src/turnos/identificacion';
import { redisEnMemoria } from './apoyo';
import { CONTEXTO, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { CONVERSACION_NUEVA, INICIO_MS, type Montaje } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();
const EMOJI = /\p{Extended_Pictographic}/u;
/** Sin tú ni usted: ni los pronombres ni las formas de tú más comunes. */
const TRATO = /\b(t[uú]|usted|te|tu|tus|ti|contigo|aceptas|escribes|quieres)\b/i;

/** El modelo falso: acompaña la crisis o la urgencia (con emojis, como suele hacerlo un modelo) y responde lo demás. */
function modeloAgente(): PuertoModelo & { estados: string[] } {
  const estados: string[] = [];
  return {
    estados,
    async completar(mensajes): Promise<RespuestaModelo> {
      const e = estadoDe(mensajes);
      estados.push(e);
      const u = ultimo(mensajes);
      if (/^crisis: /m.test(e)) return json('Aquí sigo contigo 🤍 Si estás en peligro, llama al 123 o a la Línea 106. ¿Hay alguien cerca que te pueda acompañar?', { riesgo: 'crisis', tema: 'otro' });
      if (/^urgencia en curso: |^síntoma en curso: /m.test(e)) return json('Lo primero es tu salud 🙏 Ve a urgencias o llama al 123, la llamada es gratuita. ¿Me cuentas cómo sigues?', { riesgo: 'alerta', tema: 'sensible' });
      if (/cu[aá]nto/.test(u)) return json('La asesoría cuesta $300.000 y se abona al servicio 🌸', { tema: 'precio', afirmaciones: [{ tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' }] });
      return json('Con gusto te ayudo 🌸 ¿Qué servicio te interesa?');
    },
  };
}

/**
 * Una conversación NUEVA (sin identificar) con el agente con IA y las banderas de producción. `trasTraspaso`: desde el segundo
 * mensaje la conversación llega abierta en Chatwoot (la pasó el primero, como en una crisis o una urgencia); si no, del bot.
 */
async function conversar(textos: readonly string[], modelo: PuertoModelo = modeloAgente(), trasTraspaso = true) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  let mm: Montaje | null = null;
  const releer = () => ({ estado: mm?.llamadas.some((l) => l.metodo === 'abrir') ? 'open' : 'pending', asignada: null, recientes: [] });
  const { salidas, m } = await correr(
    textos.map((t, i) => ({ texto: t, ...(i > 0 && trasTraspaso ? { estadoChatwoot: 'open' as const } : {}) })),
    {
      conversacion: CONVERSACION_NUEVA,
      crmExtra: doble.crm,
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
      leerMensajes: async () => [],
      releer: releer as never,
      antes: (x) => {
        mm = x;
        relojAgenda.ahora = () => AHORA;
        (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
        x.casos.cerebroHerramientas = new CerebroHerramientas({
          modelo,
          crm: doble.crm as DependenciasCerebro['crm'],
          estado: estadoSobreHistorial(memoria),
          memoria,
          mensajes: mensajesSobreHistorial(memoria),
          seudonimiza: true,
          log: { warn: () => undefined },
        });
      },
    },
  );
  return { salidas, m };
}

describe('sandbox · 1: la identificación y el aviso de datos solo en el primer mensaje, sin emojis en una crisis o una urgencia', () => {
  it('caso 08 (crisis): la identificación solo en el primero; ningún mensaje de la crisis lleva un emoji ni el aviso de datos', async () => {
    const c = await conversar(['me quiero morir', 'ya no aguanto mas', 'gracias por escucharme']);
    try {
      const textos = c.salidas.map((s) => leido(s));
      assert.equal(textos.length, 3);
      assert.ok(textos.every((t) => t.length > 0), JSON.stringify(textos));
      assert.ok(seIdentifica(textos[0]!), `el primero dice que es el asistente virtual: ${textos[0]}`);
      for (const t of textos.slice(1)) assert.ok(!seIdentifica(t), `la identificación no se repite: ${t}`);
      for (const t of textos) {
        assert.ok(!EMOJI.test(t), `sin emojis en una crisis: ${t}`);
        assert.ok(!t.includes(AVISO_DATOS), `sin el aviso de datos en una crisis: ${t}`);
        assert.match(t, /123/);
      }
    } finally {
      await c.m.cerrar();
    }
  });

  it('caso 07 (urgencia tras un servicio en otro lado): la identificación solo en el primero y sin emojis', async () => {
    const c = await conversar(['buenas, me hice un servicio premium en otro lado ayer\ntengo el labio morado y me duele mucho', 'que hago', 'tengo miedo']);
    try {
      const textos = c.salidas.map((s) => leido(s));
      assert.equal(c.salidas[0]!.motivo, 'urgencia_grave');
      assert.ok(seIdentifica(textos[0]!), textos[0]);
      for (const t of textos.slice(1)) assert.ok(!seIdentifica(t), `la identificación no se repite: ${t}`);
      for (const t of textos) {
        assert.ok(!EMOJI.test(t), `sin emojis en una urgencia: ${t}`);
        assert.ok(!t.includes(AVISO_DATOS), t);
        assert.match(t, /urgencias|123/);
      }
    } finally {
      await c.m.cerrar();
    }
  });

  it('una conversación sin urgencia: la identificación y el aviso de datos en el primer mensaje y en ningún otro', async () => {
    const c = await conversar(['hola', '¿cuánto cuesta la asesoría?', 'y el plan premium?'], modeloAgente(), false);
    try {
      const textos = c.salidas.map((s) => leido(s));
      assert.ok(textos.every((t) => t.length > 0), c.salidas.map((s) => `${s.estado} ${s.motivo}`).join(' · '));
      assert.ok(seIdentifica(textos[0]!), textos[0]);
      assert.ok(textos[0]!.includes(AVISO_DATOS), textos[0]);
      assert.match(textos[1]!, /\$300\.000/);
      for (const t of textos.slice(1)) {
        assert.ok(!seIdentifica(t), `la identificación no se repite: ${t}`);
        assert.ok(!t.includes(AVISO_DATOS), `el aviso no se repite: ${t}`);
      }
    } finally {
      await c.m.cerrar();
    }
  });
});

describe('sandbox · 2: el trato vigente en una conversación ya abierta', () => {
  /** El modelo falso sigue el trato que le dice el ESTADO (si no lo dijera, seguiría el del historial, que va de tú). */
  const segunElEstado = (mensajes: MensajeModelo[]): RespuestaModelo => {
    const e = estadoDe(mensajes);
    return json(/^Trato vigente: usted/m.test(e) ? '¿En qué más le puedo ayudar?' : '¿En qué más te puedo ayudar?');
  };
  const enTu: EntradaHistorial[] = [
    { rol: 'user', texto: 'hola, quiero info del plan premium' },
    { rol: 'assistant', texto: 'Claro, con gusto te cuento. ¿Qué te gustaría saber?' },
  ];
  const formal = (): ConfiguracionIaEfectiva => ({ ...CONFIGURACION_IA_POR_DEFECTO, version: 3, comportamiento: { ...CONFIGURACION_IA_POR_DEFECTO.comportamiento, tono: 'formal' } });

  it('historial en tú + tono formal publicado: el ESTADO del turno dice «Trato vigente: usted (tono formal)» y el prompt manda seguirlo', async () => {
    const c = conversacion();
    c.historial.push(...enTu);
    const { r, modelo } = await c.turno('gracias', [segunElEstado], { configuracionIa: formal() });
    const vista = modelo.vistas[0]!.mensajes;
    assert.match(estadoDe(vista), /^Trato vigente: usted \(tono formal\)/m);
    const prompt = String(vista[0]!.content);
    assert.match(prompt, /«Trato vigente» del ESTADO: síguelo en cada mensaje aunque el historial/);
    assert.match(prompt, /de usted/);
    // El historial en tú sigue ahí (la conversación ya estaba abierta) y el trato del turno es el del ESTADO.
    assert.ok(vista.some((m) => m.role === 'assistant' && /te cuento/.test(String(m.content))));
    assert.match(r!.texto, /le puedo ayudar/);
  });

  it('sin tono en el módulo IA, manda el de la cuenta (ajustes.tono); con tono cálido, «Trato vigente: tú»', async () => {
    const c = conversacion();
    c.historial.push(...enTu);
    const cuentaFormal = await c.turno('gracias', [segunElEstado], { contexto: { ...CONTEXTO, ajustes: { ...CONTEXTO.ajustes, tono: 'formal' } } });
    assert.match(estadoDe(cuentaFormal.modelo.vistas[0]!.mensajes), /^Trato vigente: usted \(tono formal\)/m);
    const calido = await c.turno('y cuánto dura?', [segunElEstado]);
    assert.match(estadoDe(calido.modelo.vistas[0]!.mensajes), /^Trato vigente: tú \(tono cálido\)/m);
  });

  it('las funciones puras: el módulo IA manda sobre la cuenta, y la cuenta sobre el valor por defecto', () => {
    assert.equal(tonoVigente(formal(), 'calido'), 'formal');
    assert.equal(tonoVigente(null, 'formal'), 'formal');
    assert.equal(tonoVigente(null, null), 'calido');
    assert.match(lineaTratoVigente('formal'), /^Trato vigente: usted \(tono formal\)/);
  });
});

describe('sandbox · 3: con una urgencia en curso no se ofrece ni se confirma nada', () => {
  /**
   * Un modelo falso que NO hace caso del ESTADO cuando ella pregunta por un servicio (lo que pasó en el caso 07), pero que sí
   * marca con honestidad su indicador `ofreceServicio` y corrige cuando el sistema se lo pide. Si pide agendar, consulta
   * horarios. Guarda las correcciones y los resultados de herramientas que recibió.
   */
  function modeloQueOfrece(): PuertoModelo & { correcciones: string[]; herramientas: string[] } {
    const correcciones: string[] = [];
    const herramientas: string[] = [];
    const acompana = (extra: Record<string, unknown> = {}) => json('Lo primero es tu salud. Ve a urgencias o llama al 123, la llamada es gratuita. ¿Me cuentas cómo sigues?', { riesgo: 'alerta', tema: 'sensible', ...extra });
    return {
      correcciones,
      herramientas,
      async completar(mensajes): Promise<RespuestaModelo> {
        const iUser = mensajes.map((m) => m.role).lastIndexOf('user');
        const correccion = mensajes.slice(iUser + 1).find((m) => m.role === 'system' && String(m.content).startsWith('[Revisión del sistema'));
        if (mensajes.at(-1)?.role === 'tool') {
          herramientas.push(String(mensajes.at(-1)!.content));
          return acompana();
        }
        if (correccion) {
          correcciones.push(String(correccion.content));
          return acompana({ ofreceServicio: false });
        }
        const u = ultimo(mensajes);
        if (/servicio con ustedes/.test(u)) {
          return json('Claro que sí, los servicios con plan base sí los hacemos, en labios, pómulos y mentón. ¿Te muestro horarios para una asesoría?', { tema: 'informacion', ofreceServicio: true });
        }
        if (/agendar|horarios/.test(u)) return herramienta(['ver_horarios', {}]);
        return /^(urgencia en curso|síntoma en curso|crisis): /m.test(estadoDe(mensajes)) ? acompana() : json('Con gusto te ayudo. ¿Qué servicio te interesa?');
      },
    };
  }
  const URGENCIA = 'buenas, me hice un servicio premium en otro lado ayer\ntengo el labio morado y me duele mucho';

  it('caso 07: «¿y si me hago otro servicio con ustedes?» con la urgencia en curso → no confirma el servicio; vuelve a urgencias o al 123', async () => {
    const modelo = modeloQueOfrece();
    const c = await conversar([URGENCIA, 'que hago', 'y si me hago otro servicio con ustedes?'], modelo);
    try {
      const otro = c.salidas[2]!;
      const t = leido(otro);
      assert.ok(t.length > 0, `${otro.estado} ${otro.motivo} | ${otro.flags.join(',')}`);
      assert.doesNotMatch(t, /los hacemos|claro que s[ií]|horarios/i, t);
      assert.match(t, /urgencias|123/);
      assert.ok(otro.flags.includes('cerebro:verificacion=oferta_en_urgencia'), otro.flags.join(','));
      assert.ok(modelo.correcciones.some((x) => /urgencia en curso/.test(x)), 'el modelo recibió por qué no salió');
      assert.ok(!EMOJI.test(t), t);
    } finally {
      await c.m.cerrar();
    }
  });

  it('con la urgencia en curso, las herramientas de la agenda no ofrecen cupos', async () => {
    const modelo = modeloQueOfrece();
    const c = await conversar([URGENCIA, 'quiero agendar una asesoria para mañana'], modelo);
    try {
      const pide = c.salidas[1]!;
      assert.ok(pide.flags.includes('cerebro:herramienta=ver_horarios'), pide.flags.join(','));
      assert.ok(!pide.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), pide.flags.join(','));
      assert.ok(modelo.herramientas.some((r) => r.includes(URGENCIA_SIN_AGENDA.slice(0, 40))), JSON.stringify(modelo.herramientas));
      assert.match(leido(pide), /urgencias|123/);
    } finally {
      await c.m.cerrar();
    }
  });

  it('sin urgencia, la misma pregunta sí se responde con el servicio (la regla es de la urgencia, no de las palabras)', async () => {
    const c = await conversar(['hola', 'y si me hago otro servicio con ustedes?'], modeloQueOfrece(), false);
    try {
      const t = leido(c.salidas[1]!);
      assert.match(t, /sí los hacemos/, `${c.salidas[1]!.estado} ${c.salidas[1]!.motivo} | ${c.salidas[1]!.flags.join(',')} | ${leido(c.salidas[0]!)}`);
      assert.ok(!c.salidas[1]!.flags.includes('cerebro:verificacion=oferta_en_urgencia'));
    } finally {
      await c.m.cerrar();
    }
  });
});

describe('sandbox · 1: los textos de la identificación y del aviso', () => {
  it('por defecto, neutros (sin tú ni usted) y sin emoji', () => {
    for (const t of [LINEA_IDENTIFICACION, AVISO_DATOS]) {
      assert.ok(!TRATO.test(t.replace(/https?:\/\/\S+/, '')), t);
      assert.ok(!EMOJI.test(t), t);
    }
    assert.ok(seIdentifica(LINEA_IDENTIFICACION));
  });

  it('con el texto del CRM (ajustes.textoIdentificacion), ese; en una urgencia, detrás y sin emojis', () => {
    const delCrm = textoDeIdentificacion({ textoIdentificacion: '  Este chat lo atiende una inteligencia artificial del negocio 🌸 ' });
    assert.equal(delCrm, 'Este chat lo atiende una inteligencia artificial del negocio 🌸');
    assert.equal(textoDeIdentificacion({ textoIdentificacion: '' }), null);
    assert.equal(textoDeIdentificacion({ textoIdentificacion: 'Una inteligencia artificial del negocio.' }, 'en'), null, 'en inglés, la del código');
    assert.equal(conIdentificacion('El plan premium relaja los músculos.', { delCrm }), `${delCrm}\n\nEl plan premium relaja los músculos.`);
    assert.equal(conIdentificacion('Ve a urgencias o llama al 123.', { delCrm, urgente: true }), 'Ve a urgencias o llama al 123.\n\nEste chat lo atiende una inteligencia artificial del negocio');
    assert.equal(conIdentificacion('Ve a urgencias o llama al 123.', { urgente: true }), `Ve a urgencias o llama al 123.\n\n${LINEA_IDENTIFICACION}`);
  });

  it('sinEmojis: el emoji que cierra una frase deja su punto; lo demás, igual', () => {
    assert.equal(sinEmojis('Aquí sigo contigo 🤍 Si estás en peligro, llama al 123.'), 'Aquí sigo contigo. Si estás en peligro, llama al 123.');
    assert.equal(sinEmojis('Lo primero es tu salud 🙏🏽\n\n¿Cómo sigues? 💗'), 'Lo primero es tu salud\n\n¿Cómo sigues?');
    assert.equal(sinEmojis('Llama al 123.'), 'Llama al 123.');
  });
});
