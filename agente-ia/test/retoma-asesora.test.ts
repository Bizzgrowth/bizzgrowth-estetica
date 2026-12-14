/**
 * (producción,; agente `eb8e4041`, bandeja de pruebas 5, conversación 3441): al volver de una asesora
 * («Que siga la IA» o «Marcar como pendiente»), la IA repetía el qué sigue del traspaso («tu caso quedó con el equipo de la
 * negocio… lo revisan mañana desde las 8:00 a. m.») y la pasaba OTRA VEZ a una persona con el motivo viejo («el cliente pidió
 * hablar con una persona»), y desde ahí callaba. De punta a punta (CasosTurno sobre PGlite con el cerebro con herramientas y
 * un modelo SIMULADO que hace lo que hizo el real en producción cuando nada le dice que la conversación volvió). Todo sintético.
 *
 *  1. El caso de producción: el turno de la vuelta lleva «Al volver de una persona» en el ESTADO y lo que hablaron la asesora y
 *     el cliente en el historial; no repite el qué sigue, no la pasa otra vez y sigue ofreciendo el cupo. Solo ese turno.
 *  2. Tras la vuelta, el cliente vuelve a pedir una persona: sí la pasa (con la regla de siempre de los datos).
 *  3. «Que siga la IA» con el botón (IaContinua): el turno se encola con la espera de la ráfaga y retoma igual.
 *  4. Dos idas y vueltas seguidas: cada vuelta cierra el traspaso anterior, cada traspaso real calla a la IA y ningún mensaje
 *     recibe dos respuestas.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { CerebroHerramientas, type DependenciasCerebro } from '../src/cerebro/cerebro';
import { estadoSobreHistorial, mensajesSobreHistorial } from '../src/cerebro/proveedor';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { IaContinua } from '../src/turnos/ia-continua';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import { redisEnMemoria } from './apoyo';
import { herramienta, texto } from './cerebro-herramientas-apoyo';
import { dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { CONVERSACION_NUEVA, INICIO_MS, montar, type Montaje } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const QUE_SIGUE = 'Listo, paso tu conversación al equipo. Tu caso quedó con el equipo del negocio con el resumen; lo revisan mañana desde las 8:00 a. m.';
const ASESORA = '¿Es para plan premium o para servicios? Tengo disponibilidad el jueves en la mañana.';
const RESPUESTA = 'Para plan premium en la frente. El jueves en la mañana me sirve, ojalá temprano.';
const OFERTA = 'Para el plan premium en la frente tengo el jueves 29 a las 8:00 a. m. ¿Te lo aparto?';

const fin = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const contenido = (x: MensajeModelo) => String(x.content ?? '');
const ultimoDeElla = (m: MensajeModelo[]) => contenido([...m].reverse().find((x) => x.role === 'user') ?? ({ content: '' } as MensajeModelo)).toLowerCase();
const estadoDe = (m: MensajeModelo[]) => m.map(contenido).find((c) => c.includes('ESTADO DEL TURNO')) ?? '';

/**
 * El modelo como el real en la conversación 3441: si nada le dice que volvió de una persona, lee su propio traspaso en el
 * historial, repite el qué sigue y la vuelve a pasar «porque pidió una persona». Si el ESTADO le dice que volvió, retoma lo
 * que ofreció la asesora (ver_horarios del jueves en la mañana). Pedir una persona: pasar_a_asesora (lo decide el modelo).
 */
function modeloComoElReal(): PuertoModelo & { peticiones: MensajeModelo[][] } {
  const peticiones: MensajeModelo[][] = [];
  return {
    peticiones,
    async completar(mensajes): Promise<RespuestaModelo> {
      peticiones.push(JSON.parse(JSON.stringify(mensajes)) as MensajeModelo[]);
      const ultima = mensajes.at(-1);
      if (ultima?.role === 'tool') {
        const llamada = [...mensajes].reverse().find((x) => x.role === 'assistant' && x.tool_calls?.length)?.tool_calls?.[0]?.function.name;
        if (llamada === 'ver_horarios') return fin(OFERTA, { tema: 'agenda', afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] });
        const ok = /"ok":true/.test(contenido(ultima));
        if (/plan premium en la frente/.test(ultimoDeElla(mensajes))) return fin(`${QUE_SIGUE} ${OFERTA}`, { tema: 'persona' });
        return ok ? fin(QUE_SIGUE, { tema: 'persona' }) : fin('Con gusto te paso con el equipo. ¿Me compartes tu nombre completo, tu documento y tu edad?', { tema: 'persona' });
      }
      const u = ultimoDeElla(mensajes);
      if (/una persona|alguien/.test(u)) return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide hablar con una persona.' }]);
      if (/plan premium en la frente/.test(u)) {
        if (estadoDe(mensajes).includes('vuelta de una persona:')) return herramienta(['ver_horarios', { dia: '2026-10-29', franja: 'manana', servicio: 'Plan premium' }]);
        return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'El cliente pidió hablar con una persona.' }]);
      }
      return fin('Con gusto te ayudo. ¿Qué te gustaría mejorar?');
    },
  };
}

interface Salida {
  enviado: string[];
  notas: string[];
  abrir: number;
  flags: string[];
  motivo: string | null;
  estado: string | null;
}

/** El agente de producción (cerebro con herramientas) con un Chatwoot que se puede abrir (traspaso) y devolver (pending). */
async function agente() {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA });
  const memoria = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
  const modelo = modeloComoElReal();
  /** Lo que Chatwoot devuelve al leer los mensajes (solo lo de las personas: lo del agente ya está en su historial). */
  const chat: MensajeHistorial[] = [];
  let estadoCw: 'pending' | 'open' = 'pending';
  // Chatwoot numera los mensajes de la cuenta en orden (del cliente, del agente y de las asesoras) y los fecha en orden.
  let id = 95_000;
  // La hora real (como la del historial del agente, que fecha con Date.now()), siempre creciente.
  let reloj = 0;
  const anotarEnChat = (tipo: number, textoChat: string, remitenteTipo: string, remitenteId: string): number => {
    const nuevo = (id += 1);
    chat.push({ id: nuevo, tipo, privado: false, texto: textoChat, creadoEnMs: (reloj = Math.max(reloj + 1, Date.now())), remitenteTipo, remitenteId, estado: 'sent', adjuntos: [] });
    return nuevo;
  };
  const m: Montaje = await montar('produccion', {
    crmExtra: doble.crm,
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
    leerMensajes: async () => [...chat],
    releer: (() => ({ estado: estadoCw, asignada: null, recientes: [] })) as never,
    // Lo que envía el agente queda en Chatwoot (la nota de voz, como un adjunto sin texto).
    alEnviar: (_c, textoEnviado) => String(anotarEnChat(1, textoEnviado ?? '', 'agent_bot', '1')),
  });
  relojAgenda.ahora = () => AHORA;
  (m.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
  m.casos.cerebroHerramientas = new CerebroHerramientas({
    modelo,
    crm: doble.crm as DependenciasCerebro['crm'],
    estado: estadoSobreHistorial(memoria),
    memoria,
    mensajes: mensajesSobreHistorial(memoria),
    seudonimiza: true,
    log: { warn: () => undefined },
  });
  const conv = CONVERSACION_NUEVA;
  let enS = 0;
  const db = m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

  const procesar = async (t: ReturnType<Montaje['trabajo']>): Promise<Salida> => {
    const antes = m.llamadas.length;
    await m.casos.procesar(t);
    const nuevas = m.llamadas.slice(antes).filter((l) => l.conversacion === conv);
    const de = (met: string) => nuevas.filter((l) => l.metodo === met);
    if (de('abrir').length) estadoCw = 'open';
    const fila = (await db.query(`SELECT flags, motivo, estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [t.mensajeId])).rows[0];
    return {
      enviado: de('enviar').map((l) => String(l.args[0])),
      notas: de('nota').map((l) => String(l.args[0])),
      abrir: de('abrir').length,
      flags: ((fila?.['flags'] as string[] | null) ?? []).map(String),
      motivo: (fila?.['motivo'] as string | null) ?? null,
      estado: (fila?.['estado'] as string | null) ?? null,
    };
  };

  return {
    m,
    modelo,
    conv,
    db,
    estado: () => estadoCw,
    /** Un mensaje del cliente (con la conversación como está en Chatwoot). */
    async cliente(textoCliente: string): Promise<Salida & { id: number }> {
      enS += 60;
      const nuevo = anotarEnChat(0, textoCliente, 'contact', '77');
      const t = m.trabajo({ conversacion: conv, texto: textoCliente, enS, estadoChatwoot: estadoCw }, String(nuevo));
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      return { ...(await procesar(t)), id: nuevo };
    },
    /** Una asesora le escribe desde Chatwoot (con la conversación abierta). */
    asesora(textoAsesora: string): void {
      enS += 60;
      anotarEnChat(1, textoAsesora, 'user', '12');
    },
    /** «Marcar como pendiente»: Chatwoot avisa y el webhook devuelve la conversación al bot. */
    async devolver(): Promise<void> {
      estadoCw = 'pending';
      await m.casos.devolverAlBot(conv, false);
    },
    /** El turno que retoma lo último del cliente (`trabajoDeRetoma`: llave `-<id>`, `retomaDe`). */
    async retomar(mensaje: { id: number; texto: string }): Promise<Salida> {
      const t = { ...m.trabajo({ conversacion: conv, texto: mensaje.texto, enS }, String(-mensaje.id)), retomaDe: mensaje.id };
      return procesar(t);
    },
    procesar,
    chat,
  };
}

/**
 * Pide una persona y queda con el equipo.: pasa a la primera, sin pedirle los datos (antes:
 * la primera vez se le pedían y la segunda pasaba; la segunda frase ya no hace falta).
 */
async function pasarAPersona(a: Awaited<ReturnType<typeof agente>>, frases: [string, string]): Promise<void> {
  const s1 = await a.cliente(frases[0]);
  assert.equal(s1.abrir, 1, 'la primera vez la pasa a una persona');
  assert.equal(a.estado(), 'open');
}

/** El ESTADO y el historial que vio el modelo en la primera petición de un turno (la última petición con ese mensaje). */
function vistaDelTurno(modelo: { peticiones: MensajeModelo[][] }, desde: number) {
  const primera = modelo.peticiones[desde]!;
  return { estado: estadoDe(primera), historial: primera.filter((x) => x.role === 'assistant' || x.role === 'user').map(contenido).join('\n') };
}

const relojAntes = relojAgenda.ahora;
after(() => {
  relojAgenda.ahora = relojAntes;
});

describe('al volver de una persona, la IA retoma con el contexto', () => {
  it('el caso de la conversación 3441: no repite el qué sigue, no la vuelve a pasar y sigue ofreciendo el cupo', async () => {
    const a = await agente();
    try {
      await pasarAPersona(a, ['Quiero hablar con una persona', 'No quiero dar datos, pásame con una persona']);
      a.asesora(ASESORA);
      // Mientras sigue abierta, lo que ella responde no lo contesta la IA.
      const abierta = await a.cliente(RESPUESTA);
      assert.deepEqual(abierta.enviado, [], 'con la conversación abierta, la IA calla');
      await a.devolver();
      const desde = a.modelo.peticiones.length;
      const s = await a.retomar({ id: abierta.id, texto: RESPUESTA });
      const vista = vistaDelTurno(a.modelo, desde);
      // Lo que le dice el sistema al modelo: volvió de una persona (el texto de «Al volver de una persona» del CRM).
      assert.match(vista.estado, /vuelta de una persona: una persona del equipo atendió esta conversación y te la devolvió/);
      assert.doesNotMatch(vista.estado, /nota al equipo: esta conversación ya tiene una nota/);
      assert.doesNotMatch(vista.estado, /ya pidió una persona/);
      // Lo que hablaron la asesora y el cliente entra al historial del modelo.
      assert.match(vista.historial, /\[Escrito por una asesora del equipo\] ¿Es para plan premium o para servicios\? Tengo disponibilidad el jueves en la mañana\./);
      // Ni otro traspaso ni el qué sigue: retoma y ofrece el cupo.
      assert.equal(s.abrir, 0, 'no la vuelve a pasar a una persona');
      assert.deepEqual(s.notas.filter((n) => /paso esta conversación a una persona/.test(n)), [], 'sin nota de traspaso con el motivo viejo');
      assert.equal(s.enviado.length, 1);
      assert.doesNotMatch(s.enviado[0]!, /quedó con el equipo/);
      assert.match(s.enviado[0]!, /jueves 29 a las 8:00/);
      assert.ok(s.flags.includes('cerebro:vuelta_de_persona'), s.flags.join(' '));
      assert.ok(s.flags.includes('cerebro:herramienta=ver_horarios'));
      const conv = (await a.db.query(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [a.conv])).rows[0];
      assert.equal(conv?.['estado'], 'bot');
      // Solo el turno de la vuelta: el siguiente ya no lleva la línea.
      const desde2 = a.modelo.peticiones.length;
      const siguiente = await a.cliente('¿Y cuánto dura la asesoría?');
      assert.doesNotMatch(vistaDelTurno(a.modelo, desde2).estado, /vuelta de una persona/);
      assert.ok(!siguiente.flags.includes('cerebro:vuelta_de_persona'));
      // La misma vuelta repetida (los dos avisos de Chatwoot) no responde dos veces.
      const repetida = await a.retomar({ id: abierta.id, texto: RESPUESTA });
      assert.deepEqual(repetida.enviado, []);
    } finally {
      await a.m.cerrar();
    }
  });

  it('tras la vuelta, si vuelve a pedir una persona, sí la pasa', async () => {
    const a = await agente();
    try {
      await pasarAPersona(a, ['Quiero hablar con una persona', 'No quiero dar datos, pásame con una persona']);
      a.asesora(ASESORA);
      const abierta = await a.cliente(RESPUESTA);
      await a.devolver();
      const s = await a.retomar({ id: abierta.id, texto: RESPUESTA });
      assert.equal(s.abrir, 0);
      // Lo nuevo es un motivo real: vuelve a pedir una persona (los datos, una vez; si insiste, pasa).
      await pasarAPersona(a, ['Mejor quiero hablar otra vez con una persona', 'Sí, pásame con una persona por favor']);
      const conv = (await a.db.query(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [a.conv])).rows[0];
      assert.equal(conv?.['estado'], 'escalada');
    } finally {
      await a.m.cerrar();
    }
  });

  it('«Que siga la IA» con el botón: espera la ráfaga, retoma con el contexto y no la vuelve a pasar', async () => {
    const a = await agente();
    try {
      await pasarAPersona(a, ['Quiero hablar con una persona', 'No quiero dar datos, pásame con una persona']);
      a.asesora(ASESORA);
      const abierta = await a.cliente(RESPUESTA);
      const encolados: { datos: Record<string, unknown>; llave: string; retrasoMs?: number }[] = [];
      let estadoBoton = 'open';
      const chatwoot = {
        conversacionCruda: async () => ({ id: Number(a.conv), status: estadoBoton, labels: ['pide-humano'], inbox_id: 3, meta: { sender: { id: 77, name: 'Persona', phone_number: '+570000000000' } }, messages: [] }),
        pasarAPendiente: async () => {
          estadoBoton = 'pending';
          await a.devolver();
        },
        quitarEtiqueta: async () => undefined,
        leerMensajes: async () => [...a.chat],
        nota: async () => undefined,
      } as unknown as PuertoChatwoot;
      const ia = new IaContinua(
        chatwoot,
        a.m.db as never,
        { encolar: async (_tipo: string, datos: Record<string, unknown>, llave: string, retrasoMs?: number) => void encolados.push({ datos, llave, ...(retrasoMs !== undefined ? { retrasoMs } : {}) }) },
        { devolverAlBot: (c: string, r?: boolean) => a.m.casos.devolverAlBot(c, r), esperaDeRetomaMs: () => 8_000 },
      );
      const r = await ia.continuar(a.conv, { chatwootUsuarioId: 12, nombre: 'Asesora de prueba' });
      assert.equal(r.resultado, 'respondera');
      assert.equal(encolados.length, 1);
      assert.equal(encolados[0]!.llave, `turno--${abierta.id}`);
      assert.equal(encolados[0]!.retrasoMs, 8_000, 'con la espera de la ráfaga de un turno normal');
      const trabajo = { ...(encolados[0]!.datos as unknown as ReturnType<Montaje['trabajo']>), creadoEn: new Date(INICIO_MS + 600_000).toISOString() };
      const s = await a.procesar(trabajo);
      assert.equal(s.abrir, 0);
      assert.equal(s.enviado.length, 1);
      assert.match(s.enviado[0]!, /jueves 29 a las 8:00/);
      assert.ok(s.flags.includes('cerebro:vuelta_de_persona'));
    } finally {
      await a.m.cerrar();
    }
  });

  it('dos idas y vueltas seguidas: cada vuelta cierra el traspaso, cada traspaso calla a la IA y nada se responde dos veces', async () => {
    const a = await agente();
    try {
      // Primera ida y vuelta.
      await pasarAPersona(a, ['Quiero hablar con una persona', 'No quiero dar datos, pásame con una persona']);
      a.asesora(ASESORA);
      const abierta1 = await a.cliente(RESPUESTA);
      assert.deepEqual(abierta1.enviado, []);
      await a.devolver();
      const v1 = await a.retomar({ id: abierta1.id, texto: RESPUESTA });
      assert.equal(v1.abrir, 0);
      assert.ok(v1.flags.includes('cerebro:vuelta_de_persona'));
      // Segunda ida: un motivo nuevo y real (vuelve a pedir una persona) la pasa y la IA calla otra vez.
      await pasarAPersona(a, ['Mejor quiero hablar otra vez con una persona', 'Sí, pásame con una persona por favor']);
      a.asesora('Listo, ya revisé tu caso. ¿Seguimos con el plan premium en la frente el jueves?');
      const abierta2 = await a.cliente('Sí, Para plan premium en la frente el jueves temprano.');
      assert.deepEqual(abierta2.enviado, [], 'con el segundo traspaso, la IA calla');
      // Segunda vuelta: otra vez la línea, y retoma sin pasarla.
      await a.devolver();
      const desde = a.modelo.peticiones.length;
      const v2 = await a.retomar({ id: abierta2.id, texto: 'Sí, Para plan premium en la frente el jueves temprano.' });
      assert.match(vistaDelTurno(a.modelo, desde).estado, /vuelta de una persona:/);
      assert.equal(v2.abrir, 0);
      assert.equal(v2.enviado.length, 1);
      assert.doesNotMatch(v2.enviado[0]!, /quedó con el equipo/);
      assert.ok(v2.flags.includes('cerebro:vuelta_de_persona'));
      // Nunca dos respuestas al mismo mensaje: cada mensaje de Chatwoot tiene a lo sumo un turno enviado.
      const filas = (await a.db.query(`SELECT chatwoot_mensaje_id, estado FROM turnos WHERE chatwoot_conversacion_id = $1`, [a.conv])).rows;
      const enviados = filas.filter((f) => f['estado'] === 'enviado').map((f) => Math.abs(Number(f['chatwoot_mensaje_id'])));
      assert.equal(new Set(enviados).size, enviados.length, `respondidos dos veces: ${enviados.join(', ')}`);
      // Y repetir las vueltas no responde nada.
      assert.deepEqual((await a.retomar({ id: abierta1.id, texto: RESPUESTA })).enviado, []);
      assert.deepEqual((await a.retomar({ id: abierta2.id, texto: 'Sí, Para plan premium en la frente el jueves temprano.' })).enviado, []);
    } finally {
      await a.m.cerrar();
    }
  });
});
