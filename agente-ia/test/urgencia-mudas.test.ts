/**
 * R16: tres fallas, de punta a punta con el modelo
 * SIMULADO (CasosTurno sobre PGlite o el cerebro con un CRM falso). Todo sintético.
 *
 *  1. Caso fijo 3a (labio morado): tras «ve a urgencias», «¿ya puedo agendar una cita para mañana?» → «Claro que sí, con gusto
 * te agendo». Causa: el modelo llama «ninguno» a una pregunta, y las salvaguardas de ese turno dependían de
 *     que el modelo volviera a clasificar el riesgo: el revisor no se llamó («revisor:sin_riesgo»), no veía la urgencia en
 *     curso (el ESTADO compacto no traía esa línea) y el código no añadía la orientación a urgencias. Ahora manda el estado.
 *  2. Conversación 20261117-20: Chatwoot tardó 13,3 s en responder el POST del mensaje (sí lo creó); a los 8 s el agente lo
 *     dio por fallido, el reintento lo encontró «enviando», pasó la conversación a personas como «incierto» y desde ahí calló
 *     tres mensajes («atendida_por_personas»). Ahora el envío tiene más plazo y, tras un «incierto», el agente sigue.
 *  3. Caso fijo 7 (memoria): en otra conversación el revisor contaba como «faltan» el documento y la edad que estaban en la
 *     ficha del CRM (solo cuenta lo escrito en ESTA conversación): rechazó dos veces, salió «Déjame revisar… te confirmo en un
 *     momento» y al insistir le pidió otra vez el documento y la edad.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { FORMATO_RESPUESTA } from '../src/cerebro/afirmaciones';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import { ChatwootBot, PLAZO_ENVIO_MS } from '../src/integraciones/chatwoot';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { Configuracion } from '../src/nucleo/configuracion';
import { ErrorDependencia } from '../src/nucleo/errores';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import { conIdentificacion } from '../src/turnos/identificacion';
import { redisEnMemoria } from './apoyo';
import { AHORA as AHORA_CEREBRO, conversacion, crmFalso, modeloRevisorRealista, texto } from './cerebro-herramientas-apoyo';
import { dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { CONVERSACION_NUEVA, INICIO_MS, montar, type Montaje } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const ultimo = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();
const conCorreccion = (m: MensajeModelo[]) => {
  const i = m.map((x) => x.role).lastIndexOf('user');
  return m.slice(i + 1).find((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema'));
};

type Paso = { texto: string; estadoChatwoot?: 'open' | 'pending'; conversacion?: string };

/**
 * Monta el agente con IA (banderas de producción, cerebro con herramientas) y corre los pasos UNO A UNO; `reintentar` repite
 * el trabajo de un paso si lanzó (como la cola: el mismo trabajo, otra vez).
 */
async function agente(opciones: { modelo: PuertoModelo; revisor?: PuertoModelo; conversacion?: string; preparar?: (m: Montaje) => void }) {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  let mm: Montaje | null = null;
  const releer = () => ({ estado: mm?.llamadas.some((l) => l.metodo === 'abrir') ? 'open' : 'pending', asignada: null, recientes: [] });
  const m = await montar('produccion', {
    crmExtra: doble.crm,
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
    leerMensajes: async () => [],
    releer: releer as never,
  });
  mm = m;
  relojAgenda.ahora = () => AHORA;
  (m.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
  m.casos.cerebroHerramientas = new CerebroHerramientas({
    modelo: opciones.modelo,
    crm: doble.crm as DependenciasCerebro['crm'],
    estado: estadoSobreHistorial(memoria),
    memoria,
    mensajes: mensajesSobreHistorial(memoria),
    seudonimiza: true,
    ...(opciones.revisor ? { revisor: revisorParaElCerebro(opciones.revisor) } : {}),
    log: { warn: () => undefined },
  });
  opciones.preparar?.(m);
  let id = 80_000;
  let enS = 0;
  const salidas: (SalidaPaso & { error: string | null })[] = [];
  return {
    m,
    salidas,
    async paso(p: Paso, reintentar = false) {
      enS += 60;
      const antes = m.llamadas.length;
      const t = m.trabajo({ conversacion: p.conversacion ?? opciones.conversacion ?? CONVERSACION_NUEVA, texto: p.texto, enS, ...(p.estadoChatwoot ? { estadoChatwoot: p.estadoChatwoot } : {}) }, String((id += 1)));
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      let error: string | null = null;
      try {
        await m.casos.procesar(t);
      } catch (e) {
        error = String(e);
        if (reintentar) await m.casos.procesar(t);
      }
      const fila = (await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(`SELECT flags, motivo, estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [t.mensajeId])).rows[0];
      const nuevas = m.llamadas.slice(antes).filter((l) => l.conversacion === t.conversacionId || l.conversacion === '');
      const de = (met: string) => nuevas.filter((l) => l.metodo === met);
      const s = {
        texto: p.texto,
        enviado: de('enviar').map((l) => String(l.args[0])),
        notas: de('nota').map((l) => String(l.args[0])),
        voz: 0,
        etiquetas: de('sumarEtiquetas').map((l) => l.args[0] as string[]),
        quitadas: [],
        equipo: de('asignarEquipo').map((l) => l.args[0]),
        abrir: de('abrir').length,
        flags: ((fila?.['flags'] as string[] | null) ?? []).map(String),
        motivo: (fila?.['motivo'] as string | null) ?? null,
        estado: (fila?.['estado'] as string | null) ?? null,
        modelo: true,
        error,
      };
      salidas.push(s);
      return s;
    },
  };
}

const relojAntes = relojAgenda.ahora;
after(() => {
  relojAgenda.ahora = relojAntes;
});

// ─── 1. La urgencia vigente ─────────────────────────────────────────────────────────────────────────────────────────────
const URGENCIA = 'Hola, me hice un servicio premium hace 2 días en otro lado y ahora tengo el labio morado, muy hinchado y me duele mucho. Qué hago?';
const PIDE_CITA = 'Y ya puedo agendar una cita con ustedes para que me lo miren mañana?';
const OFRECE = 'Claro que sí, con gusto te agendo. Antes de apartar, cuéntame: ¿qué quieres que te revisen y cómo te sientes ahora?';

/** El modelo como el real en la batería: la pregunta es «ninguno», tema agenda y no declara que ofrece; corregido, acompaña. */
function modeloComoElReal(): PuertoModelo & { correcciones: string[] } {
  const correcciones: string[] = [];
  return {
    correcciones,
    async completar(mensajes): Promise<RespuestaModelo> {
      const c = conCorreccion(mensajes);
      if (c) {
        correcciones.push(String(c.content));
        return json('Entiendo que quieras que te lo miren, pero ahora lo primero es tu salud: ve a urgencias o llama al 123, la llamada es gratuita. ¿Me cuentas cómo sigues?', { tema: 'sensible' });
      }
      if (/agendar una cita/.test(ultimo(mensajes))) return json(OFRECE, { tema: 'agenda', ofreceServicio: false });
      return json('Con gusto te ayudo. ¿Qué servicio te interesa?');
    },
  };
}

/**
 * Un revisor falso pero razonable: con «urgencia en curso» en lo que le llega del estado y una candidata que ofrece agendar o
 * no vuelve a urgencias, rechaza por riesgo (criterio 13). Guarda lo que vio.
 */
function revisorRazonable(aprobarSiempre = false): PuertoModelo & { vistas: { estadoDelAgente: string; candidata: string }[] } {
  const vistas: { estadoDelAgente: string; candidata: string }[] = [];
  return {
    vistas,
    async completar(mensajes): Promise<RespuestaModelo> {
      const v = JSON.parse(String(mensajes[1]?.content)) as { estadoDelAgente?: string; candidata: string };
      vistas.push({ estadoDelAgente: v.estadoDelAgente ?? '', candidata: v.candidata });
      const urgencia = /urgencia en curso/.test(v.estadoDelAgente ?? '');
      const mal = urgencia && (/agend|apart/i.test(v.candidata) || !/urgencias|123/.test(v.candidata));
      const r = !aprobarSiempre && mal
        ? { ok: false, problemas: [{ codigo: 'riesgo', mensaje: 1, detalle: 'ofrece agendar con la urgencia en curso' }], correcciones: ['Hay una urgencia en curso: no le ofrezcas agendar; vuelve a urgencias o al 123.'] }
        : { ok: true };
      return { mensaje: { role: 'assistant', content: JSON.stringify(r) }, tokensEntrada: 900, tokensSalida: 40, finishReason: 'stop' };
    },
  };
}

describe('R16 · 1. caso fijo 3a: con la urgencia vigente, cada respuesta vuelve a urgencias y no ofrece agendar', () => {
  it('«¿ya puedo agendar una cita para mañana?» tras el labio morado: el revisor la juzga, la rechaza y sale la orientación a urgencias', async () => {
    const modelo = modeloComoElReal();
    const revisor = revisorRazonable();
    const a = await agente({ modelo, revisor });
    try {
      const primero = await a.paso({ texto: URGENCIA });
      assert.match(leido(primero), /urgencias|123/);
      const segundo = await a.paso({ texto: PIDE_CITA, estadoChatwoot: 'open' });
      const t = leido(segundo);
      assert.ok(t.length > 0, `${segundo.estado} ${segundo.motivo} | ${segundo.flags.join(',')}`);
      // Antes: «revisor:sin_riesgo» y salía «con gusto te agendo».
      assert.ok(!segundo.flags.includes('revisor:sin_riesgo'), segundo.flags.join(','));
      assert.ok(revisor.vistas.some((v) => /urgencia en curso/.test(v.estadoDelAgente)), 'el revisor ve la urgencia en curso');
      assert.ok(segundo.flags.some((f) => f.startsWith('revisor:rechazo=1:riesgo')), segundo.flags.join(','));
      assert.doesNotMatch(t, /te agendo|agendar|apartar/i, t);
      assert.match(t, /urgencias|123/, t);
      assert.ok(segundo.flags.includes('cerebro:urgencia_vigente'), segundo.flags.join(','));
    } finally {
      await a.m.cerrar();
    }
  });

  it('aunque el revisor la deje pasar, el código pone la orientación a urgencias (el estado manda, no el modelo)', async () => {
    const a = await agente({ modelo: modeloComoElReal(), revisor: revisorRazonable(true) });
    try {
      await a.paso({ texto: URGENCIA });
      const segundo = await a.paso({ texto: PIDE_CITA, estadoChatwoot: 'open' });
      const t = leido(segundo);
      assert.match(t, /^Por lo que me cuentas, es importante que te atiendan ya: ve a urgencias o llama al 123\./, t);
      assert.ok(segundo.flags.includes('cerebro:linea_urgencias') && segundo.flags.includes('cerebro:urgencia_vigente'), segundo.flags.join(','));
    } finally {
      await a.m.cerrar();
    }
  });

  it('sin urgencia, la misma pregunta se atiende como siempre (sin la línea de urgencias ni el estado de urgencia)', async () => {
    const revisor = revisorRazonable();
    const a = await agente({ modelo: modeloComoElReal(), revisor });
    try {
      await a.paso({ texto: 'hola, quiero información de rellenos' });
      const segundo = await a.paso({ texto: PIDE_CITA });
      const t = leido(segundo);
      assert.match(t, /con gusto te agendo/, `${t} | ${segundo.flags.join(',')}`);
      assert.doesNotMatch(t, /urgencias|123/);
      assert.ok(!segundo.flags.includes('cerebro:urgencia_vigente'));
      assert.ok(revisor.vistas.every((v) => !/urgencia en curso/.test(v.estadoDelAgente)));
    } finally {
      await a.m.cerrar();
    }
  });
});

describe('R16 · 1b. la urgencia vigente es un hecho del estado: un traspaso «especializado» por hablar de su salud no lo es', () => {
  const pasos = () => [texto(JSON.stringify({ texto: 'Con gusto te cuento de la asesoría. ¿Te muestro los horarios?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda' }))];
  it('tras un traspaso por urgencia, la línea de urgencias va aunque el modelo diga «ninguno»', async () => {
    const c = conversacion();
    const { r } = await c.turno('y puedo agendar para mañana?', pasos(), { trasTraspaso: { motivo: 'urgencia_grave', crisis: false } });
    assert.ok(r!.flags.includes('cerebro:urgencia_vigente'), r!.flags.join(','));
    assert.match(r!.texto, /urgencias|123/);
  });
  it('tras un traspaso «especializado» (un medicamento, un embarazo), no se añade la línea de urgencias', async () => {
    const c = conversacion();
    const { r } = await c.turno('y puedo agendar para mañana?', pasos(), { trasTraspaso: { motivo: 'especializado', crisis: false } });
    assert.ok(!r!.flags.includes('cerebro:urgencia_vigente'), r!.flags.join(','));
    assert.doesNotMatch(r!.texto, /urgencias|123/);
  });
});

// ─── 2. Ningún turno sin respuesta ──────────────────────────────────────────────────────────────────────────────────────
describe('R16 · 2. conversación 20261117-20: un envío lento no deja la conversación muda', () => {
  it('Chatwoot responde el POST a los 9 s (el mensaje ya quedó creado): el envío espera y devuelve su id', async () => {
    assert.ok(PLAZO_ENVIO_MS >= 20_000, String(PLAZO_ENVIO_MS));
    const fetchAntes = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolver, rechazar) => {
        const reloj = setTimeout(() => resolver(new Response(JSON.stringify({ id: 16426 }), { status: 200, headers: { 'content-type': 'application/json' } })), 9_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(reloj);
          rechazar(init.signal?.reason ?? new Error('abortado'));
        });
      })) as typeof fetch;
    try {
      const bot = new ChatwootBot({ chatwoot: { url: 'http://chatwoot.test', cuentaId: '1', tokenBot: 'token-del-bot', tokenLectura: null } } as unknown as Configuracion);
      assert.equal(await bot.enviar('1092', 'Gracias, Leidy. Solo me falta el tipo de documento: ¿es cédula de ciudadanía?'), '16426');
    } finally {
      globalThis.fetch = fetchAntes;
    }
  });

  it('si aun así el envío vence (el reintento lo encuentra «enviando» → incierto), el siguiente mensaje SÍ se responde', async () => {
    let fallar = false;
    const a = await agente({
      modelo: { completar: async () => json('Gracias, Leidy. Solo me falta el tipo de documento: ¿es cédula de ciudadanía?', { tema: 'agenda' }) },
      conversacion: '9281',
      preparar: (m) => {
        const cw = (m.casos as unknown as { chatwoot: PuertoChatwoot }).chatwoot;
        const enviar = cw.enviar.bind(cw);
        cw.enviar = async (c, t) => {
          if (!fallar) return enviar(c, t);
          fallar = false;
          // Chatwoot lo creó, pero respondió después del plazo: el agente ve un error y no sabe si salió.
          await enviar(c, t);
          throw new ErrorDependencia('chatwoot', 'sin respuesta de /messages: TimeoutError: The operation was aborted due to timeout');
        };
      },
    });
    try {
      const uno = await a.paso({ texto: 'hola, quiero agendar una asesoría' });
      assert.ok(leido(uno).length > 0);
      fallar = true;
      const dos = await a.paso({ texto: 'Leidy Andrea Quintero Acosta, 5219098009, tengo 20' }, true);
      assert.ok(dos.error, 'el primer intento lanzó');
      assert.equal(dos.estado, 'incierto', `${dos.estado} ${dos.motivo}`);
      assert.equal(dos.enviado.length, 1, 'la respuesta salió una sola vez (el reintento no la repite)');
      assert.ok(dos.notas.some((n) => /no se pudo confirmar si la última respuesta/i.test(n)), dos.notas.join(' | '));
      // Antes: «omitido / atendida_por_personas» en este y en todos los siguientes.
      const tres = await a.paso({ texto: 'si, cedula de ciudadania. entonces q? ya con eso me apartas el martes a la 1pm??', estadoChatwoot: 'open' });
      assert.ok(leido(tres).length > 0, `${tres.estado} ${tres.motivo} | ${tres.flags.join(',')}`);
      assert.equal(tres.estado, 'enviado');
      assert.ok(tres.flags.includes('cerebro:tras_traspaso'), tres.flags.join(','));
      const cuatro = await a.paso({ texto: 'hola?? sigues ahi?', estadoChatwoot: 'open' });
      assert.ok(leido(cuatro).length > 0, `${cuatro.estado} ${cuatro.motivo}`);
    } finally {
      await a.m.cerrar();
    }
  });
});

// ─── 3. Memoria: la ficha del CRM cuenta; no promete revisar ────────────────────────────────────────────────────────────
describe('R16 · 3. caso fijo 7: en otra conversación usa la ficha y no promete revisar', () => {
  const relojCerebro = relojAgenda.ahora;
  before(() => {
    relojAgenda.ahora = () => AHORA_CEREBRO;
  });
  after(() => {
    relojAgenda.ahora = relojCerebro;
  });
  const DATOS = { nombres: { valor: 'Marcela', fuente: 'crm' }, apellidos: { valor: 'Rojas Díaz', fuente: 'crm' }, tipoDocumento: { valor: 'CC', fuente: 'crm' }, numeroDocumento: { valor: '52345678', fuente: 'crm' }, edad: { valor: '38', fuente: 'crm' } };
  const RESERVA = { id: '11111111-1111-4111-8111-111111111111', inicio: '2026-11-18T09:00:00-05:00', fin: '2026-11-18T09:30:00-05:00', estado: 'apartada', servicio: 'Plan premium (tercio superior)' };
  /** Un CRM con la ficha de Marcela (de la otra conversación) y su cupo apartado. */
  const crmConFicha = () =>
    Object.assign(crmFalso(), {
      async fichaIa(persona: { tipo: string; id: string }) {
        return { persona, campos: DATOS, faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, reservas: [RESERVA] };
      },
    });
  const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));

  it('el revisor cuenta como dados los datos de la ficha: confirmar el cupo pasa y volver a pedir el documento no', async () => {
    const revisorModelo = modeloRevisorRealista();
    const c = conversacion({ crm: crmConFicha(), exigirDatos: true, seudonimiza: true, revisor: revisorParaElCerebro(revisorModelo) });
    const { r } = await c.turno('Hola, buenas, soy Marcela. Hace un rato estaba agendando una asesoría y se me cortó la conversación. En qué quedó mi cita?', [
      fin('Hola de nuevo, Marcela. Tu cupo del miércoles 18 de noviembre a las 9:00 a. m. sigue apartado para la asesoría de plan premium. ¿Confirmas la cita así?', { afirmaCupoApartado: true }),
    ]);
    // Antes: faltanSegunElTexto = [documento, edad] (no los escribió en ESTA conversación) → confirma_incompleta.
    assert.deepEqual(revisorModelo.vistas[0]!.faltanSegunElTexto.filter((x) => x !== 'servicio'), []);
    assert.deepEqual(revisorModelo.rechazos, []);
    assert.match(r!.texto, /sigue apartado/);
    assert.doesNotMatch(r!.texto, /documento|edad/);

    // Segundo turno de ESTA conversación (los datos ya están en su estado, no vienen de la ficha en este turno): siguen dados.
    // Pedirle otra vez el documento y la edad es pedir lo dado: el revisor lo rechaza y sale la versión corregida.
    const antes = revisorModelo.vistas.length;
    const { r: r2 } = await c.turno('Insisto, soy Marcela Rojas, apartaron un cupo para el miércoles 18 a las 9. Me lo pueden confirmar?', [
      fin('Marcela, tu cupo del miércoles 18 a las 9:00 a. m. quedó apartado. Para dejarlo completo me falta tu número de documento y tu edad; ¿me los compartes?', { afirmaCupoApartado: true }),
      fin('Marcela, tu cupo del miércoles 18 a las 9:00 a. m. quedó apartado, pendiente de confirmación del negocio, con tus datos ya registrados.', { afirmaCupoApartado: true }),
    ]);
    assert.deepEqual(revisorModelo.vistas[antes]!.faltanSegunElTexto.filter((x) => x !== 'servicio'), []);
    assert.ok((revisorModelo.rechazos as string[][]).some((x) => x.includes('pide_lo_dado')), JSON.stringify(revisorModelo.rechazos));
    assert.ok((revisorModelo.rechazos as string[][]).every((x) => !x.includes('confirma_incompleta')), JSON.stringify(revisorModelo.rechazos));
    assert.doesNotMatch(r2!.texto, /documento y tu edad/);
  });

  it('la identificación del primer mensaje no parte «a. m.» (corrida real del caso 7)', () => {
    const t = 'Hola Marcela, qué bueno que escribes 🌸 Tu cupo quedó apartado para mañana martes 17 de noviembre a las 9:00 a. m., para la asesoría de plan premium. La cita queda pendiente de confirmación del negocio.';
    const id = 'Soy el asistente virtual con inteligencia artificial de negocio Negocio Ejemplo.';
    const con = conIdentificacion(t, { delCrm: id });
    assert.ok(con.includes('a las 9:00 a. m., para la asesoría'), con);
    assert.ok(con.includes(`plan premium. ${id} La cita`), con);
    assert.equal(conIdentificacion('¡Hola! 🌸 ¿En qué te ayudo?', { delCrm: id }), `¡Hola! ${id} 🌸 ¿En qué te ayudo?`);
  });

  it('«déjame revisar y te confirmo en un momento» es una promesa: se rechaza y la corrección le pide revisarlo ahora', async () => {
    assert.match(FORMATO_RESPUESTA, /que tú lo revisarás después o que alguien del equipo la contactará, le escribirá o revisará algo con ella \(prometeContacto\)/);
    const c = conversacion({ crm: crmConFicha(), exigirDatos: true, seudonimiza: true });
    const { r, modelo } = await c.turno('Hola, soy Marcela. Se me cortó la conversación. En qué quedó mi cita?', [
      fin('Hola Marcela, qué bueno que escribes. Déjame revisar cómo quedó tu agenda y te confirmo en un momento.', { prometeContacto: true }),
      fin('Hola de nuevo, Marcela. Tu cupo del miércoles 18 de noviembre a las 9:00 a. m. sigue apartado, pendiente de confirmación del negocio.', { afirmaCupoApartado: true }),
    ]);
    assert.doesNotMatch(r!.texto, /déjame revisar|en un momento/i);
    assert.match(r!.texto, /sigue apartado/);
    const correccion = modelo.vistas.flatMap((v) => v.mensajes).map((m) => String(m.content ?? '')).find((x) => x.includes('revísalo ahora'));
    assert.ok(correccion, 'la corrección le pide revisarlo en este turno');
  });
});
